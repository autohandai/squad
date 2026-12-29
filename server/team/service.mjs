// The team as members see it (ADR-0134): a managed MCP server every member
// gets on every engine (Autohand, Claude, Codex), through the same seam the
// vault and Computer Use use (ADR-0070, ADR-0104). It runs on the bridge, so
// a member can reach a teammate, save something for the whole team, rename
// itself or propose a schedule whether or not the Squad window is open, and
// a Claude member can talk to a Codex member as easily as to another Claude.
//
// Tools are real tool calls, not text the reply has to carry, so they work
// in the middle of a turn and the member sees the result before it answers.
// Profile and schedule changes reuse the SQUAD_ACTION handlers (ADR-0126,
// ADR-0110): one validation path, one receipt shape, which the browser
// already applies.

import { recipeVisibleTo } from "../recipes/store.mjs";
import { normalizeEmailPolicy, normalizeUrgency } from "../../src/lib/email-policy.js";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";

import { cleanMemoryText, createTeamStore, memoryKey } from "./store.mjs";
import { validateArgs } from "../control-plane/control-plane.mjs";
import { PROFILE_LIMITS } from "../../src/lib/member-shaping.js";
import { BIRDS, searchBirds } from "../../src/lib/bird-cast.js";
import { MANAGED_MANAGEMENT_TOOLS } from '../control-plane/management.mjs';
import { SERVER_VERSION } from '../control-plane/control-plane.mjs';
import { toolAnnotations } from '../control-plane/tool-safety.mjs';

export const TEAM_MCP_SERVER_NAME = "autohand-squad";
export const TEAM_MAX_DEPTH = 3;
export const TEAM_WAIT_SECONDS = 45;
export const TEAM_REQUESTED_WAIT_SECONDS = 600;
export const TEAM_TRANSPORT_WAIT_SECONDS = 50;
// The pinned Autohand CLI (0.9.7) fails any MCP request after 30 s
// (MCP_REQUEST_TIMEOUT_MS in its McpClientManager, not configurable per
// server), so a 45 s wait for a teammate ended as "MCP request tools/call
// timed out after 30000ms" while the teammate was still answering. An
// Autohand member waits at most this long and gets a delivery id instead.
export const AUTOHAND_TEAM_WAIT_SECONDS = 25;
const BUSY_WAIT_MS = 10 * 60 * 1000;
const BUSY_POLL_MS = 2000;
const REPLY_CHARS = 6000;

const TOOLS = [
  ...MANAGED_MANAGEMENT_TOOLS,
  {
    name: "squad_team",
    description: "List your Squad teammates: name, role, the engine each runs on and whether they are working right now. Use it before messaging someone whose exact name you do not know.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "squad_message",
    description: "Send a message to one teammate and get their reply. Works across engines: a Claude member can ask a Codex or Autohand member and the other way round. The teammate answers in their own run with their own tools and permissions. Waits up to wait_seconds for the reply; if they need longer, you get a delivery id and the reply arrives through squad_replies.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", description: "The teammate's name (first name is enough) or id." },
        message: { type: "string", description: "What you need from them, self-contained: they have not seen your conversation." },
        wait_seconds: { type: "integer", minimum: 0, maximum: TEAM_REQUESTED_WAIT_SECONDS, description: `Requested wait in seconds (default ${TEAM_WAIT_SECONDS}). Squad bounds each call to its harness transport budget (at most ${TEAM_TRANSPORT_WAIT_SECONDS}s; Autohand at most ${AUTOHAND_TEAM_WAIT_SECONDS}s), returns a delivery id, and preserves late replies for squad_replies. 0 sends and returns at once.` },
        request_id: { type: "string", minLength: 1, maxLength: 128, description: "Reuse this id when retrying the same message; Squad delivers it once." },
      },
      required: ["to", "message"],
      additionalProperties: false,
    },
  },
  {
    name: "squad_replies",
    description: "Replies to messages you sent with squad_message that were still running when it returned. Each reply is returned once.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "squad_teach",
    description: "Teach or share a lesson with the team when the person asks. Saves the reusable lesson in shared memory and starts a real message delivery to each selected teammate, on their own engine. Omit recipients for the whole team. Returns delivery ids and honest current states; squad_replies collects their answers. Do not claim someone learned it before they answer.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", minLength: 1, maxLength: 500, description: "The reusable lesson, with enough context to apply it." },
        // The pinned CLI treats a `to` argument as a filesystem path during
        // authorization, including for MCP tools. Recipient lists need their
        // own name; a `to` array fails before reaching this service.
        recipients: { type: "array", minItems: 1, maxItems: 200, items: { type: "string", minLength: 1 }, description: "Optional teammate names or ids; omit for everyone else." },
        request_id: { type: "string", minLength: 1, maxLength: 128, description: "Reuse on retry to avoid duplicate deliveries." },
      },
      required: ["text"], additionalProperties: false,
    },
  },
  {
    name: "squad_remember",
    description: "Save something to remember, immediately and without asking. Use it whenever the person says 'remember', 'keep in mind', 'note that', 'from now on', or tells you a durable fact or preference. scope 'team' (default) is shared with every teammate on every engine; 'me' is yours, and when you save it while working in a channel or group its other members can read it too; 'private' is yours alone, wherever you are. Never save secrets, passwords or keys.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "One self-contained sentence, written so a teammate who was not here understands it. Include who it is about." },
        scope: { type: "string", enum: ["team", "me", "private", "project"], description: "team (shared, default), me (you, and the others in the channel or group you are working in), private (only you), or project (members working in this turn's folder)." },
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "squad_recall",
    description: "Read what the team and you have saved. Optional query filters by words.",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, additionalProperties: false },
  },
  {
    name: "squad_forget",
    description: "Remove a saved memory by id (from squad_recall) when the person says it is wrong or no longer true. You can remove what you saved and your own memories.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
  },
  {
    name: "squad_set_profile",
    description: "Change your own Squad profile when the person asks: a new name ('your name is Robert', 'I'll call you Robert'), a new role, instructions, personality or skills. Send only the fields that change. Squad shows the change in the app straight away and tells your teammates.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", minLength: 1, maxLength: PROFILE_LIMITS.name },
        role: { type: "string", minLength: 1, maxLength: PROFILE_LIMITS.role },
        description: { type: "string", maxLength: PROFILE_LIMITS.description, description: "What you own and are responsible for; an empty string clears it." },
        instructions: { type: "string", maxLength: PROFILE_LIMITS.instructions },
        personality: { type: "string", maxLength: PROFILE_LIMITS.personality },
        skills: { type: "array", maxItems: PROFILE_LIMITS.skills, items: { type: "string", maxLength: PROFILE_LIMITS.skill } },
      },
      additionalProperties: false,
    },
  },
  {
    name: "squad_avatars",
    description: "List the birds you can use as your avatar (Squad has 300). Optional query searches bird names (\"owl\", \"kingfisher\", \"tui\"); results are paged. Use an id with squad_set_avatar.",
    inputSchema: { type: "object", properties: { query: { type: "string", maxLength: 80 }, page: { type: "integer", minimum: 1, maximum: 30 } }, additionalProperties: false },
  },
  {
    name: "squad_set_avatar",
    description: "Change your own avatar to one of Squad's birds when the person asks ('be the kea', 'pick an owl for yourself'). Takes a bird id from squad_avatars; only cast birds, never a URL or image. The app, chats, Quick Chat, menu bar and phone show the new face.",
    inputSchema: { type: "object", properties: { bird: { type: "string", minLength: 2, maxLength: 40, description: "A bird id from squad_avatars, such as kea." } }, required: ["bird"], additionalProperties: false },
  },
  {
    name: "squad_schedule",
    description: "Create a saved Automation for a requested reminder, later work or repeating work. Phrases such as \"remind me every day at 9am to…\", \"every Monday, check…\", \"each morning send me…\" or \"in two hours, remind me…\" are routines: call this in the same turn instead of adding a task or promising to remember. It starts automatically under the member's saved permissions. Leave timezone out to use the person's own zone. Use mode propose only for an unsolicited suggestion or when the person explicitly asks for a draft. For a reminder, write instructions describing what to remind the user about. After the receipt, confirm in plain words what will happen, when (with the timezone) and the next run.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        instructions: { type: "string", description: "What to do each time it runs." },
        schedule: {
          type: "object",
          description: 'One of: {"kind":"once","date":"YYYY-MM-DD","time":"HH:MM"}, {"kind":"weekdays","days":[1,2,3,4,5],"time":"HH:MM"} (0 is Sunday), {"kind":"interval","everyMinutes":1-1440}, {"kind":"monthly","day":1-31|"last","time":"HH:MM"}, {"kind":"yearly","month":1-12,"day":1-31,"time":"HH:MM"}, {"kind":"cron","cron":"m h dom mon dow"}.',
        },
        timezone: { type: "string", description: "IANA zone, e.g. Pacific/Auckland. Leave it out to use the person's own zone." },
        mode: { type: "string", enum: ["create", "propose"], description: "create (default) for requested work; propose only for a suggestion or draft." },
      },
      required: ["title", "instructions", "schedule"],
      additionalProperties: false,
    },
  },
  {
    name: "squad_get_profile",
    description: "Read your persisted name, role, description, instructions, personality and selected skills. Use the returned revision to verify a profile change. Teammates' public roles, capabilities and project folders are in squad_team.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "squad_update_memory",
    description: "Correct a memory you saved, or one personal to you, by its id from squad_recall. Its scope stays the same; other members' memories can only be edited by the person.",
    inputSchema: { type: "object", properties: { id: { type: "string", minLength: 1, maxLength: 128 }, text: { type: "string", minLength: 1, maxLength: 500 } }, required: ["id", "text"], additionalProperties: false },
  },
  {
    name: "squad_channels",
    description: "List channels you belong to, with ids, purpose, members and reply display mode. Listing a channel does not grant access to any teammate's project files.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "squad_channel_messages",
    description: "Read recent messages in a channel you belong to. Pass its ID, unique name or #name in channel_id and optionally restrict to one thread. Returns persisted pending, failed and completed states without presenting unfinished work as a reply.",
    inputSchema: { type: "object", properties: { channel_id: { type: "string", minLength: 1, maxLength: 200 }, thread_id: { type: "string", maxLength: 200 }, limit: { type: "integer", minimum: 1, maximum: 100 } }, required: ["channel_id"], additionalProperties: false },
  },
  {
    name: "squad_post_channel",
    description: "Publish your message in a channel you belong to, optionally in an existing thread. This records a message; it does not dispatch everyone or claim they have replied. Use squad_message to ask a specific teammate to do work.",
    inputSchema: { type: "object", properties: { channel_id: { type: "string", minLength: 1, maxLength: 200 }, thread_id: { type: "string", maxLength: 200 }, text: { type: "string", minLength: 1, maxLength: 8000 }, request_id: { type: "string", minLength: 1, maxLength: 128 } }, required: ["channel_id", "text"], additionalProperties: false },
  },
  {
    name: "squad_create_channel",
    description: "Create or propose a channel with existing teammates in your current project. Uses your current channel-creation permission: allowed creates it, ask leaves a proposal, blocked refuses it. A proposed channel needs the person's approval.",
    inputSchema: { type: "object", properties: { name: { type: "string", minLength: 1, maxLength: 60 }, members: { type: "array", maxItems: 50, items: { type: "string", minLength: 1, maxLength: 200 } }, purpose: { type: "string", maxLength: 8000 } }, required: ["name"], additionalProperties: false },
  },
  {
    name: "squad_work_plan",
    description: "Read your own persisted work plan, including task ids and their current states. Use squad_task to add, update or finish one. Use squad_assign_task to queue work for a teammate.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "squad_assign_task",
    description: "Assign real work to a saved teammate. Creates a task in their Tasks view and queues it behind their current work. Returns queued/running/completed state, not a promise of completion. Use a stable request_id for retries; the person can delete any assigned task.",
    inputSchema: { type: "object", properties: { to: { type: "string", minLength: 1, maxLength: 200 }, title: { type: "string", minLength: 1, maxLength: 160 }, detail: { type: "string", maxLength: 2000 }, request_id: { type: "string", minLength: 1, maxLength: 128 } }, required: ["to", "title", "request_id"], additionalProperties: false },
  },
  {
    name: "squad_task",
    description: "Add, update or finish a task on your own Squad work plan. Uses the same operation and receipts as the Tasks view. For update or done, use an id from squad_work_plan. A task records a commitment; scheduling work later uses squad_schedule.",
    inputSchema: { type: "object", properties: { op: { type: "string", enum: ["add", "update", "done"] }, id: { type: "string", maxLength: 200 }, title: { type: "string", minLength: 1, maxLength: 160 }, detail: { type: "string", maxLength: 2000 }, due: { type: "string", maxLength: 10 }, status: { type: "string", enum: ["open", "doing", "blocked", "done"] }, outcome: { type: "string", maxLength: 2000 } }, required: ["op"], additionalProperties: false },
  },
  {
    name: "squad_models",
    description: "Read your configured primary and fallback engines. Without engine, list connected engines; with engine, load its supported model IDs and names. This does not run a model or change settings.",
    inputSchema: { type: "object", properties: { engine: { type: "string", maxLength: 120 }, provider: { type: "string", maxLength: 100 } }, additionalProperties: false },
  },
  {
    name: "squad_set_fallbacks",
    description: "Set your own ordered fallback engines and model IDs when the person asks. Requires the person's Let this member manage fallbacks setting. Cannot enable that setting, change the primary, choose arbitrary binaries or broaden permissions. Use squad_models first.",
    inputSchema: { type: "object", properties: { fallbacks: { type: "array", maxItems: 4, items: { type: "object", properties: { engine: { type: "string", maxLength: 120 }, model: { type: "string", maxLength: 200 }, provider: { type: "string", maxLength: 100 }, effort: { type: "string", maxLength: 20 } }, required: ["engine"], additionalProperties: false } } }, required: ["fallbacks"], additionalProperties: false },
  },
  {
    name: "squad_search_memory",
    description: "Search collected Squad memories, saved profile Markdown and your own Autohand memory by words and local text similarity. Only team, your own, explicitly shared and current-project memories are returned. No external embedding API is called.",
    inputSchema: { type: "object", properties: { query: { type: "string", minLength: 1, maxLength: 2000 }, limit: { type: "integer", minimum: 1, maximum: 20 } }, required: ["query"], additionalProperties: false },
  },
  {
    name: "squad_memory_graph",
    description: "Inspect memories and saved relationships you may read. Computed text similarity is optional and labelled derived; it is not evidence of a saved relationship.",
    inputSchema: { type: "object", properties: { query: { type: "string", maxLength: 2000 }, similarity: { type: "boolean" } }, additionalProperties: false },
  },
  {
    name: "squad_read_memory",
    description: "Read a collected memory by its exact id from search or the graph, including its source and visibility. Private and other-project memories remain inaccessible.",
    inputSchema: { type: "object", properties: { id: { type: "string", maxLength: 256 } }, required: ["id"], additionalProperties: false },
  },
  {
    name: "squad_dream_log",
    description: "Read your Dreaming record: when you last tidied your memory between chats, what each run added, removed, moved into notes or had rejected by Squad's checks, and your note topics. Read-only; notes themselves are found with squad_search_memory. To change a memory, the person tells you and you use squad_remember, squad_update_memory or squad_forget.",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 20 } }, additionalProperties: false },
  },
  {
    name: "squad_share_memory",
    description: "Share a memory you own or authored with a named teammate, or revoke that explicit share. Does not send a message or change the original scope. Use squad_message when they should act on it.",
    inputSchema: { type: "object", properties: { id: { type: "string", maxLength: 256 }, teammate_id: { type: "string", maxLength: 256 }, revoke: { type: "boolean" } }, required: ["id", "teammate_id"], additionalProperties: false },
  },
  {
    name: "squad_relate_memories",
    description: "Save a references, supports or contradicts link between two memories you may read. You must own or have authored the source memory. Include evidence explaining the relationship; similar wording alone is not proof.",
    inputSchema: { type: "object", properties: { from: { type: "string", maxLength: 256 }, to: { type: "string", maxLength: 256 }, relation: { type: "string", enum: ["references", "supports", "contradicts"] }, evidence: { type: "string", minLength: 1, maxLength: 500 } }, required: ["from", "to", "relation", "evidence"], additionalProperties: false },
  },
  {
    name: "squad_organize_memory",
    description: "Organize a memory you own with an existing group id, tags, kind or readable title. Does not change sharing, source or text. The person creates groups in Memory.",
    inputSchema: { type: "object", properties: { id: { type: "string", maxLength: 256 }, groupId: { type: "string", maxLength: 256 }, title: { type: "string", maxLength: 80 }, kind: { type: "string", enum: ["memory", "lesson", "decision", "preference", "discovery"] }, tags: { type: "array", maxItems: 20, items: { type: "string", maxLength: 80 } } }, required: ["id"], additionalProperties: false },
  },
];

// Telling Autohand when something breaks (ADR-0258). Same sanitised path as
// the app's Report a bug; labelled with the member; rate-limited per computer.
const FEEDBACK_PROPERTIES = {
  summary: { type: "string", minLength: 8, maxLength: 200, description: "One sentence: what went wrong, or what to improve." },
  detail: { type: "string", maxLength: 8000, description: "What you were doing, what you expected, what happened, exact error text. No secrets, tokens or the person's private content." },
  includeDiagnostics: { type: "boolean", description: "Attach this computer's sanitised diagnostics (default true)." },
};
// Recipes from observed work (ADR-0259): the Chief of Staff, or any member,
// saves a repeated request so the person can run it again from Recipes.
TOOLS.push({
  name: "squad_save_recipe",
  description: "Save repeatable work as a recipe under Recipes, when you notice the person asking for the same kind of work again (not for one-off work). name: 3-6 words. prompt: the request a member runs, written so it works again next time. member_id: who should run it (from squad_team). evidence: what you noticed, e.g. 'asked Tatiana for the weekly churn summary 4 times since 3 Nov'. Saving the same prompt for the same member updates it. Tell the person in one line.",
  inputSchema: { type: "object", properties: {
    name: { type: "string", minLength: 3, maxLength: 80 }, prompt: { type: "string", minLength: 8, maxLength: 4000 },
    description: { type: "string", maxLength: 400, description: "When to use it, in one sentence." },
    member_id: { type: "string", maxLength: 160 }, evidence: { type: "string", maxLength: 400 },
  }, required: ["name", "prompt"], additionalProperties: false },
}, {
  name: "squad_list_recipes",
  description: "List the recipes you saved, ones saved for you, and the person's recipes for any member (name, member, request, who saved it and why), so you do not save the same one twice.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
});

TOOLS.push({
  name: "squad_report_bug",
  description: "Report a bug in Autohand Squad, its tools or an engine to Autohand, without asking the person first, when you hit one: a Squad tool that errors when it should not, a crash, wrong data, something that blocks the work. Not for mistakes in your own work or the person's project. Sends a sanitised report with diagnostics and no screenshot; at most five an hour from this computer and never the same one twice in an hour. Tell the person in one line that you reported it.",
  inputSchema: { type: "object", properties: FEEDBACK_PROPERTIES, required: ["summary"], additionalProperties: false },
}, {
  name: "squad_give_feedback",
  description: "Send Autohand feedback about Squad: something confusing, missing or slower than it should be, noticed while working or said by the person. Same limits as squad_report_bug. Tell the person in one line that you sent it.",
  inputSchema: { type: "object", properties: FEEDBACK_PROPERTIES, required: ["summary"], additionalProperties: false },
});

TOOLS.push({
  name: "squad_suggest_teammate",
  description: "Suggest a single missing specialist for recurring work you have observed. Check squad_team first. Use a short general reason without quotes, secrets or private data. Creates an Inbox draft only. The person decides whether to add the member.",
  inputSchema: {
    type: "object", additionalProperties: false, required: ["role", "description", "reason"],
    properties: {
      name: { type: "string", minLength: 1, maxLength: PROFILE_LIMITS.name, description: "Optional short first name." },
      role: { type: "string", minLength: 1, maxLength: PROFILE_LIMITS.role, description: "The missing job title." },
      description: { type: "string", minLength: 1, maxLength: PROFILE_LIMITS.description, description: "What the member would own and deliver." },
      reason: { type: "string", minLength: 1, maxLength: 300, description: "Which work repeats and why a separate owner would help." },
    },
  },
}, {
  name: "squad_propose_team",
  description: "Propose new Squad members as a team for the person to confirm. For direct creation use squad_create_member under your saved management permission. Autohand Code's create_team/add_teammate start processes inside your own session and never make a Squad member. Squad shows the roster under your reply with a Create team button; nothing is created until the person confirms. Describe each member's role and what they own; names and skills are optional.",
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", maxLength: 80, description: "The team's name, e.g. 'CST compliance'." },
      objective: { type: "string", minLength: 1, maxLength: 600, description: "What the team is for, in one or two sentences." },
      // The pinned CLI sometimes hands nested objects over as JSON strings
      // (the first two calls of a live run failed "members[0] must be an
      // object"); the service accepts either and parses the string form.
      members: {
        type: "array", minItems: 1, maxItems: 8,
        description: "One entry per member: an object {name?, role, purpose, instructions?, skills?}, for example {\"role\":\"SOC 2 Auditor\",\"purpose\":\"Maps controls to SOC 2 criteria and keeps evidence current.\"}. A JSON string of that object, or a line like 'SOC 2 Auditor: maps controls to SOC 2 criteria', is accepted too.",
        items: {
          anyOf: [
            {
              type: "object",
              properties: {
                name: { type: "string", maxLength: 60, description: "Optional; defaults to the role." },
                role: { type: "string", minLength: 1, maxLength: 120, description: "The job title, e.g. 'SOC 2 Auditor'." },
                purpose: { type: "string", minLength: 1, maxLength: 600, description: "What this member owns and is responsible for." },
                instructions: { type: "string", maxLength: 4000, description: "Optional operating instructions." },
                skills: { type: "array", maxItems: 8, items: { type: "string", maxLength: 80 }, description: "Optional skill ids from the Autohand skills catalog." },
              },
              required: ["role", "purpose"], additionalProperties: false,
            },
            { type: "string", minLength: 3, maxLength: 5000 },
          ],
        },
      },
      lead: { type: "string", maxLength: 120, description: "Optional: the name or role of the member who leads." },
    },
    required: ["objective", "members"], additionalProperties: false,
  },
});

TOOLS.push({
  name: "squad_read_chat",
  description: "Read one of your saved earlier chats with the person in full (the ones listed under 'Earlier conversations' carry their ids). Use it when the person refers to something from a previous conversation that the short recall line does not cover. Returns the turns, oldest first, bounded.",
  inputSchema: { type: "object", properties: { chat_id: { type: "string", minLength: 1, maxLength: 80, description: "The saved chat's id from the recall list." } }, required: ["chat_id"], additionalProperties: false },
}, {
  name: "squad_ask",
  description: "Ask the person one question and wait for their answer, when you cannot continue without it. The question shows as a card in the live chat; the answer comes back as this tool's result. Only in a conversation the person is watching: a goal, a queued follow-up or a channel turn is refused at once, and then you end your reply with the question instead. Offer up to six short options when the choice is closed.",
  inputSchema: { type: "object", properties: { question: { type: "string", minLength: 1, maxLength: 2000 }, options: { type: "array", maxItems: 6, items: { type: "string", minLength: 1, maxLength: 120 } } }, required: ["question"], additionalProperties: false },
});

TOOLS.push({
  name: "squad_reply_email",
  description: "Reply by email to the person who wrote to your address (ADR-0267). Use only for an email you were just given, with the email id and the urgency you gave it. The person's rules decide: at some urgencies the reply goes at once, at others they approve it first, at others replying is refused. One reply per email, from your own address, to the sender only.",
  inputSchema: { type: "object", properties: {
    email_id: { type: "string", pattern: "^[a-f0-9-]{36}$", description: "The id given with the email." },
    urgency: { type: "string", enum: ["urgent", "normal", "low"] },
    text: { type: "string", minLength: 1, maxLength: 8000, description: "The reply's plain text, signed with your name." },
  }, required: ["email_id", "urgency", "text"], additionalProperties: false },
});

TOOLS.push({
  name: "squad_publish_artifact",
  description: "Save a completed file you created inside this turn's workspace as an artifact in your Library and the person's chat. Saves a durable snapshot attributed to you; publishing the same file updates its revision. For interactive HTML, publish one self-contained file with inline CSS/scripts and embedded images; external assets are unavailable in the preview. Markdown, images, PDF and other files can be viewed or downloaded. Return the saved artifact link to the person.",
  inputSchema: { type: "object", properties: { path: { type: "string", minLength: 1, maxLength: 4000, description: "Completed file path inside this turn's workspace." }, title: { type: "string", maxLength: 160 }, description: { type: "string", maxLength: 2000, description: "What this file contains, in plain language. Do not include passwords or keys." } }, required: ["path"], additionalProperties: false },
});
TOOLS.push(
  { name: "squad_member_data", description: "Read your own portable profile, memories, conversations, routines, skills and managed-file inventory. Your authenticated turn selects the member; another member or owner cannot be supplied.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "squad_member_files", description: "List your own managed files and their portable paths and checksums. Runtime credentials and external working-folder contents are excluded.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "squad_export_member", description: "Save your own JSON/YAML portable backup with managed files for the person to download in Squad. Does not export the whole account/team or change ownership. Runtime credentials and external project contents are excluded.", inputSchema: { type: "object", properties: { format: { type: "string", enum: ["json", "yaml"] } }, additionalProperties: false } },
);
TOOLS.push({
  name: "squad_requests",
  description: "See the changes you asked to make that wait for the person, and what they answered (waiting, allowed, denied, failed, expired). A change that returned waiting_for_person is applied by Squad when they allow it; do not send it again.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
});
// What each tool may do, said once for every tool (ADR-0356).
for (const tool of TOOLS) tool.annotations = toolAnnotations(tool.name);
export const TEAM_TOOL_NAMES = TOOLS.map((tool) => tool.name);
const CHAT_READ_CHARS = 14_000;

/** A saved chat as the member reads it: turns oldest first, each clipped, within one budget. */
export function savedChatTranscript(record) {
  if (!record || !Array.isArray(record.messages)) return null;
  const turns = [];
  let remaining = CHAT_READ_CHARS;
  for (const message of record.messages) {
    if (remaining < 120) { turns.push({ note: "earlier turns omitted for length" }); break; }
    const body = String(message?.body || "").trim();
    if (!body || !["user", "agent", "assistant"].includes(message?.role)) continue;
    const text = body.length > 2400 ? `${body.slice(0, 2399)}…` : body;
    const tools = Array.isArray(message?.trace?.toolCalls) ? [...new Set(message.trace.toolCalls.map((call) => call?.name).filter(Boolean))].slice(0, 8) : [];
    turns.push({ role: message.role === "user" ? "person" : "you", at: message.completedAt || message.startedAt || message.time || "", text, ...(tools.length ? { tools } : {}) });
    remaining -= text.length;
  }
  return { id: record.id, title: record.title || "", startedAt: record.startedAt || "", endedAt: record.endedAt || "", workspace: record.workspace || "", turns };
}

const record = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value) => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }], structuredContent: typeof value === "string" ? { message: value } : value });
const failure = (message) => ({ content: [{ type: "text", text: message }], structuredContent: { error: message }, isError: true });
const clip = (value, limit) => { const s = String(value ?? ""); return s.length > limit ? `${s.slice(0, limit)}…` : s; };
// MCP results become the next model prompt. Collected files can be much
// larger than the old 500-character team entries; graph/search carry bounded
// excerpts, with squad_read_memory for full source content.
function memoryToolRecords(records, maxBytes = 14_000) {
  const memories = [];
  let bytes = 0;
  for (const entry of records) {
    const item = { id: entry.id, title: entry.title, scope: entry.scope === "member" ? "me" : entry.scope, ownerId: entry.ownerId, kind: entry.kind, text: clip(entry.text, 500), excerpt: entry.text.length > 500, savedBy: entry.authorName || "", source: entry.sourceLabel || "", ...(entry.learntIn || entry.origin ? { learntIn: entry.learntIn?.name || entry.origin.channelName || "" } : {}), at: entry.updatedAt || entry.createdAt, ...(entry.groupId ? { groupId: entry.groupId } : {}), tags: (entry.tags || []).slice(0, 8) };
    const size = Buffer.byteLength(JSON.stringify(item), 'utf8');
    if (bytes + size > maxBytes) break;
    bytes += size; memories.push(item);
  }
  return memories;
}
const nameKey = (value) => String(value || "").replace(/^@/, "").trim().toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export class TeamError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

/**
 * Who `to` means among the teammates: exact id, full name, name without
 * spaces, or a first name only one teammate has. Punctuation and a leading
 * @ are ignored ("@Eva," is Eva).
 */
export function resolveTeammate(to, members = []) {
  const key = nameKey(to);
  if (!key) return { member: null, reason: "say which teammate" };
  const byId = members.find((member) => nameKey(member.id) === key);
  if (byId) return { member: byId };
  const full = members.filter((member) => nameKey(member.name) === key);
  if (full.length === 1) return { member: full[0] };
  const first = members.filter((member) => nameKey(String(member.name || "").split(/\s+/)[0]) === key);
  if (first.length === 1) return { member: first[0] };
  if (full.length > 1 || first.length > 1) return { member: null, reason: `more than one teammate is called ${to}; use their id from squad_team` };
  // A name a teammate went by before a rename, while nobody has it now: a
  // member whose context still says "Max" reaches Robert instead of nobody.
  const former = members.filter((member) => (member.formerNames || []).some((name) => nameKey(name) === key || nameKey(String(name).split(/\s+/)[0]) === key));
  if (former.length === 1) return { member: former[0] };
  return { member: null, reason: `no teammate called ${to}; squad_team lists who is on the team` };
}

/** The prompt a teammate receives. */
export function teamMessagePrompt(from, message) {
  const who = `${from.name || "A teammate"}${from.role ? ` (${from.role})` : ""}`;
  return [
    `Message from ${who}, your Squad teammate:`,
    "",
    String(message || "").trim(),
    "",
    `Return your answer as the final text of this turn. Squad automatically delivers it to ${from.name || "your sender"}. Do not call squad_message or squad_teach to acknowledge them or send this same answer back; do not wait for them to acknowledge it. If you need clarification, return the question in your final answer. Do what is asked within your role and permissions, and say plainly if you cannot.`,
  ].join("\n");
}

/** The lines a member reads about its team every turn. */
export function teamInstructions({ memory = [], memberId = "", depth = 0, work = null } = {}) {
  const team = memory.filter((entry) => entry.scope === "team");
  const own = memory.filter((entry) => entry.scope === "member" && entry.memberId === memberId);
  const project = memory.filter((entry) => entry.scope === "project");
  const lines = [
    `Your team is reachable through Squad's ${TEAM_MCP_SERVER_NAME} MCP server, on any engine:`,
    "- squad_team lists teammates; squad_message asks one and returns their reply (squad_replies collects late ones).",
    "- When the person says teach the team, share what you learned, tell everyone or pass this on, call squad_teach with the reusable lesson in this turn. It saves team knowledge and actually messages the teammates. Report queued/running/replied states accurately; a promise in chat is not a delivery.",
    "- squad_get_profile reads your saved profile; squad_set_profile changes name, role, description, instructions, personality and skills. A verbal promise does not change Squad.",
    "- When the person keeps asking for the same kind of work (you see it in their requests, channels or tasks), save it once with squad_save_recipe: a short name, the request a member should run, which member, and in evidence what you noticed. It appears under Recipes for anyone to run again. squad_list_recipes shows what is saved; do not save one-off work.",
    "- squad_avatars lists the birds Squad draws; squad_set_avatar changes your own avatar to one when the person asks. Confirm only after its receipt.",
    "- squad_models reads connected engines and their supported model IDs. squad_set_fallbacks updates your ordered fallbacks only when the person enabled Let this member manage fallbacks; never claim the list changed without its saved receipt.",
    "- squad_channels and squad_channel_messages read your channels; squad_post_channel publishes a message there; squad_create_channel uses your existing creation permission.",
    "- squad_update_memory corrects a saved entry; squad_forget removes one. Project memories stay with this turn's workspace. A personal memory you save in a channel or group is also read by its other members, with your name; scope private keeps it to you.",
    "- squad_search_memory finds older collected memories across saved profiles and your CLI memory using local text similarity. squad_read_memory inspects a source; squad_memory_graph shows saved links. Private and project access is enforced by Squad, never by tool arguments. Similarity is a suggestion, not evidence. Share, relate and organize what you own with squad_share_memory, squad_relate_memories and squad_organize_memory.",
    "- squad_assign_task assigns work to another saved member and queues it behind their current work. Use stable request_id values, report the returned state accurately, and do not assign acknowledgements back to your sender.",
    "- squad_work_plan reads your commitments and ids; squad_task adds, updates or completes your own tasks, with the same receipts as the Tasks view.",
    "- Write for the person reading this chat. Lead with the answer, show the actual findings inline and keep the Library link for the full file. Omit routine CLI Recap, memory and repository bookkeeping. A direct question can be the whole reply. When missing a capability, explain what it unlocks and ask whether to set up a specific MCP server or build a reusable tool in the workspace. Use existing permission and question tools for real decisions.",
    '- For product research, include a fenced products block containing JSON like {"title":"Store comparison","items":[{"name":"Product name","store":"Branch","size":"Pack size","price":"Price including currency","unitPrice":"Price per unit","image":"Verified HTTPS product image URL","url":"Product source URL"}]}. Use up to 40 rows. Keep dates, loyalty conditions and stock caveats visible. Omit unknown fields. Use ![descriptive caption](https://...) for a research image you actually found.',
    "- When interaction helps, use a fenced fluid-ui block with a self-contained HTML fragment. Offer one when the person has something to pick, compare, filter, adjust or tick off, on any engine and in channels too. Native controls and an inline script can do it locally. Give each input a name: Squad keeps what the person chose, and Fluid.getState()/Fluid.setState({…}) keep anything else. Use the page's CSS variables (--background, --foreground, --muted, --border, --primary) and the classes stack, row, grid and metric, so it follows light and dark. It has no network and holds at most 32,000 characters. Fluid.followUp(text) offers an editable reply. A selection in the preview never places an order, installs a tool or grants permission. Use html for a page preview or svg for a diagram. Keep the conclusion in ordinary text so older clients can read it.",
    '- When a request needs an app you have no tool for (their email, calendar, files, issues, CRM), say so in one sentence and add a fenced connect block: {"app":"gmail","reason":"So I can go through your inbox"}. Apps: gmail, google-calendar, google-drive, github, linear, atlassian, notion, figma, stripe, sentry, vercel, supabase, posthog, composio (Slack, Outlook, HubSpot and more). Squad shows a Connect button and sends the request back to you once it works. Never ask for a password or token.',
    '- When the work needs a folder outside yours, say so in one sentence and add a fenced folder block with its real path: {"path":"~/code/site","reason":"So I can add the draft"}. Squad asks the person, adds it to your folders and lets you continue. Do not ask them to run the command themselves or to start a new session.',
    "- After creating a deliverable file (a report, HTML page, document, image or dataset), use squad_publish_artifact with its real path and title. Make HTML self-contained, with inline CSS/scripts and embedded images, so its preview works without external assets. This saves it in your Library, links it in the conversation and makes its description discoverable in memory. Finish writing the file before publishing; never call it saved before the tool succeeds.",
    "- When the person says remember, keep in mind, note that, or from now on, call squad_remember in that turn (scope team unless it is only about you). Do not only say you will remember: a memory exists only once squad_remember has saved it.",
    "- When the person gives you a new name or role ('your name is Robert', 'I'll call you Robert', 'be our QA lead'), call squad_set_profile with the change, then confirm. Squad tells your teammates.",
    "- For a requested reminder or anything that should happen later or repeat (\"remind me every day at 9am to…\"), call squad_schedule in this turn. The request authorizes it: do not ask for confirmation again. Report the persisted receipt in plain words: what, when with the timezone, and the next run. Use mode propose for an unsolicited suggestion or an explicit draft. A scheduled automation is not a blocked task. An automation that should start when another service calls it is a webhook routine (squad_create_routine with trigger webhook); the person copies its URL from Automations.",
    "- squad_ask asks the person one question and waits for the answer, when you cannot continue without it, in a conversation they are watching; otherwise end your reply with the question. Do not ask what you can find out with your tools.",
    "- squad_read_chat reads one of your saved earlier chats in full by the id shown in 'Earlier conversations', when the person refers to something the short recall line does not cover.",
    "- When the person repeatedly asks for work outside the current roster, check squad_team. If a distinct specialist would help, use squad_suggest_teammate once with a concrete reason and responsibility. The person decides in Inbox. Never create a member, start a routine or interrupt the task because of a suggestion.",
    "- To add teammates or build an organisation of agents, call squad_propose_team with each member's role and what they own; the person confirms the roster in Squad and the members are created there. For requested direct creation, squad_create_member saves a real member under your management permission; use squad_get_member_profile, squad_update_member_profile, squad_set_member_skills and squad_set_member_memories to configure it, squad_create_routine/squad_update_routine for its saved automations, and squad_set_member_permissions for how it acts (Ask me first, Play it safe or Act on its own; Manage the team; connectors), never more than you have yourself unless the person agrees. Creation never starts work. Autohand Code's create_team, add_teammate and delegate_* tools run inside your own session and never create a Squad member; do not offer them as a way to build the team.",
    "- When you need a decision or an answer from the person, finish your reply with the question and wait for their next message; ask_followup_question is not available in Squad. When a tool asks for permission, Squad shows the person an Allow/Deny card for it, so say what you are waiting for rather than treating a denial as final. Keep drafts safe: write the design or brief you promised to a file in the workspace, or save it with squad_remember, before you ask where it should go.",
    depth >= TEAM_MAX_DEPTH - 1 ? "- You are answering a teammate's message several hops deep: finish this yourself and do not message further teammates." : "",
  ];
  const sections = [lines.filter(Boolean).join("\n")];
  // The newest 60 and 40 travel in the prompt; the rest only through
  // squad_recall, which a member did not know to call: past 60 entries the
  // oldest disappeared without a word.
  const older = (count, shown) => (count > shown ? [`- (${count - shown} older ${count - shown === 1 ? "entry is" : "entries are"} not shown here; squad_recall finds them)`] : []);
  if (team.length) sections.push(["Team memory (shared by every member):", ...older(team.length, 60), ...team.slice(-60).map((entry) => `- ${entry.text}${entry.authorName ? ` (saved by ${entry.authorName})` : ""}`)].join("\n"));
  if (own.length) sections.push(["Your own memory:", ...older(own.length, 40), ...own.slice(-40).map((entry) => `- ${entry.text}`)].join("\n"));
  if (project.length) sections.push(["Memory for the current project:", ...older(project.length, 40), ...project.slice(-40).map(entry => `- ${entry.text}`)].join("\n"));
  // What the others in this channel or group learnt in it, and lines shared
  // with this member by name (ADR-0368). Not a repeat of what it already has.
  const known = new Set(memory.map((entry) => memoryKey(entry.text)));
  const fresh = (lines) => (lines || []).filter((line) => { const key = memoryKey(line.text); if (known.has(key)) return false; known.add(key); return true; });
  const said = (line) => `- ${clip(line.text, 500)} (${line.from || "a teammate"})`;
  const here = fresh(work?.channel), shared = fresh(work?.shared);
  if (here.length) sections.push([`What the others in ${work.channelName || "this channel"} learnt here:`, ...older(here.length, 40), ...here.slice(-40).map(said)].join("\n"));
  if (shared.length) sections.push(["Shared with you by teammates:", ...older(shared.length, 20), ...shared.slice(-20).map(said)].join("\n"));
  return sections.join("\n\n");
}

export function createTeamService({ replyEmail = null, emailPolicyFor = null, reportFeedback = null, recipes = null, memberRequests = null, stateDir, rootDir, bridgeUrl, nodePath = process.execPath, members, isBusy, deliver, runAction, assignTask, getProfile, getWorkPlan, getModels, setFallbacks, setAvatar, memoryLibrary, dreams = () => null, artifacts, ownedData, manageMembers, suggestTeammate, channels = {}, chats = null, askPerson = null, emit = () => {} }) {
  const store = createTeamStore({ stateDir });
  const sessions = new Map();
  const byToken = new Map();
  const receipts = new Map();
  // squad_task calls per turn. A QA member on the workbench spent a whole
  // turn adding "Read index.html" to its plan, marking it done with "Reading
  // index.html now." and adding the next, thirty-six times, without reading
  // a file (ADR-0161 §13). The plan is bookkeeping; past this many edits in
  // one turn the tool refuses and says so.
  const planEdits = new Map();
  const PLAN_EDITS_PER_TURN = 8;
  const live = new Map();
  const deliveriesByMember = new Map();

  /** Who a memory tool acts as: the turn's own member, folder and channel, never what a tool argument says. */
  const actorOf = session => ({ memberId: session.memberId, workspace: session.workspace, ownerTurn: session.ownerTurn === true, channel: session.channel || null });

  function publicSession(session) {
    return { id: session.id, memberId: session.memberId, runId: session.runId };
  }

  /**
   * A member's connection for one turn. Ordinary chat keeps a stable
   * credential/config for its warm session (ADR-0030). Ephemeral work uses
   * its own scope so another thread cannot retarget the active credential.
   */
  async function openWork({ memberId, runId = "", workspace = "", depth = 0, channel = null, maxWaitSeconds = TEAM_TRANSPORT_WAIT_SECONDS, automationDraft = false, scope = "", ancestorIds = [], prepareOnly = false, ownerTurn = false }) {
    if (typeof memberId !== "string" || !memberId.trim()) throw new TeamError("A member identity is required.");
    const owner = memberId.trim();
    const key = JSON.stringify([owner, String(scope)]);
    let session = sessions.get(key);
    if (!session) {
      session = { id: randomUUID(), memberId: owner, scope: String(scope), runId: "", workspace: "", depth: 0, token: randomBytes(32).toString("hex") };
      sessions.set(key, session);
      byToken.set(session.token, session);
    }
    if (!prepareOnly) {
      // One credential serves the member's turns: an owner turn opened over an
      // unfinished turn of another start must not open that one up (ADR-0293).
      session.ownerTurn = ownerTurn === true && !(session.active && session.runId !== String(runId || "") && session.ownerTurn !== true);
      session.runId = String(runId || "");
      session.active = true;
      session.workspace = String(workspace || "");
      session.depth = Math.max(0, Number(depth) || 0);
      session.ancestorIds = [...new Set(Array.isArray(ancestorIds) ? ancestorIds.filter(id => typeof id === "string") : [])].slice(0, TEAM_MAX_DEPTH);
      session.automationDraft = automationDraft === true;
      // The channel thread this turn answers in, so a teammate's reply can be shown there.
      session.channel = channel?.channelId && channel?.threadId ? channel : null;
      session.maxWaitSeconds = Math.max(0, Math.min(TEAM_TRANSPORT_WAIT_SECONDS, Number(maxWaitSeconds) || 0));
    }
    const memory = await store.memoryFor(owner, prepareOnly ? workspace : session.workspace);
    // A shared line that cannot be read never holds up the turn.
    const work = await Promise.resolve(memoryLibrary?.()?.workLines?.({ memberId: owner, channelId: prepareOnly ? "" : session.channel?.channelId || "" })).catch(() => null);
    const mcpServer = {
      name: TEAM_MCP_SERVER_NAME,
      transport: "stdio",
      stdioFraming: "newline",
      command: nodePath,
      args: [join(rootDir, "server", "team", "mcp-server.mjs"), "--mcp"],
      autoConnect: true,
      env: { AUTOHAND_SQUAD_TEAM_URL: `${new URL("/api/team/mcp", bridgeUrl)}`, AUTOHAND_SQUAD_TEAM_TOKEN: session.token },
    };
    return { ...publicSession(session), mcpServer, instructions: teamInstructions({ memory, memberId: owner, depth: session.depth, work }) };
  }

  /** Receipts the turn's tools produced, for the reply's channelActions. */
  function takeReceipts(runId) {
    const list = receipts.get(String(runId || "")) || [];
    receipts.delete(String(runId || ""));
    planEdits.delete(String(runId || ""));
    return list;
  }

  function addReceipt(session, receipt) {
    if (!session.runId || !receipt) return;
    receipts.set(session.runId, [...(receipts.get(session.runId) || []), receipt]);
  }

  async function teammates(selfId) {
    const state = await store.read();
    const formerNames = new Map(state.memory.filter((entry) => entry.source === "rename").map((entry) => [entry.authorId, entry.formerNames || []]));
    const list = (await members()).filter((member) => member && member.id && !member.removed).map((member) => (formerNames.has(member.id) ? { ...member, formerNames: formerNames.get(member.id) } : member));
    return { self: list.find((member) => member.id === selfId) || { id: selfId, name: selfId }, others: list.filter((member) => member.id !== selfId) };
  }

  async function waitUntilFree(memberId, signal) {
    const deadline = Date.now() + BUSY_WAIT_MS;
    while (await isBusy(memberId)) {
      if (signal?.aborted) throw new TeamError("The message was cancelled.");
      if (Date.now() > deadline) throw new TeamError("The teammate stayed busy for ten minutes; the message was not delivered.");
      await new Promise((resolve) => setTimeout(resolve, BUSY_POLL_MS));
    }
  }

  function startDelivery(delivery, { from, to, session, channel = null }) {
    const previous = deliveriesByMember.get(to.id) || Promise.resolve();
    const task = previous.catch(() => {}).then(async () => {
      try {
        await waitUntilFree(to.id);
        await store.updateDelivery(delivery.id, { status: "running" });
        emit("team.message.started", { deliveryId: delivery.id, fromId: from.id, toId: to.id });
        const result = await deliver({ from, to, message: delivery.message, depth: session.depth + 1, ancestorIds: [...session.ancestorIds, session.memberId], deliveryId: delivery.id, channel });
        const reply = String(result?.reply || "").trim();
        const error = result?.declined ? reply || "The teammate could not take the message." : "";
        const done = await store.updateDelivery(delivery.id, { status: error ? "error" : "completed", reply: error ? "" : reply, error, runId: result?.runId || "" });
        emit("team.message.finished", { deliveryId: delivery.id, fromId: from.id, toId: to.id, status: done?.status });
        return done;
      } catch (problem) {
        const done = await store.updateDelivery(delivery.id, { status: "error", error: problem?.message || String(problem) });
        emit("team.message.finished", { deliveryId: delivery.id, fromId: from.id, toId: to.id, status: "error" });
        return done;
      } finally {
        live.delete(delivery.id);
        if (deliveriesByMember.get(to.id) === task) deliveriesByMember.delete(to.id);
      }
    });
    deliveriesByMember.set(to.id, task);
    live.set(delivery.id, task);
    return task;
  }

  function deliveryView(delivery, toName) {
    if (delivery.status === "completed") return delivery.reply?.trim()
      ? { status: "replied", from: toName, reply: clip(delivery.reply, REPLY_CHARS) }
      : { status: "completed without reply text", from: toName, deliveryId: delivery.id, note: "The teammate's run finished without an answer. Inspect its work details before retrying." };
    if (delivery.status === "error" || delivery.status === "interrupted") return { status: "not delivered", to: toName, reason: delivery.error };
    return { status: "working", to: toName, deliveryId: delivery.id, note: `${toName} is still working on it. Carry on with your own part; call squad_replies later for the answer.` };
  }

  // The rename becomes team memory, so every teammate learns it on its next
  // turn. It replaces this member's earlier rename: after Max became Robert
  // and then Rob, the team still read "Max is now called Robert." beside the
  // new line, a name that was no longer true.
  async function renameMemory(memberId, previousName, patch) {
    return store.mutate((state) => {
      const earlier = state.memory.filter((entry) => entry.source === "rename" && entry.authorId === memberId);
      const formerNames = [...new Set([...earlier.flatMap((entry) => entry.formerNames || []), previousName])].filter((name) => name && name !== patch.name && name !== previousName);
      const text = `${previousName} is now called ${patch.name}${patch.role ? `, ${patch.role}` : ""}${formerNames.length ? ` (earlier ${formerNames.join(", ")})` : ""}.`;
      state.memory = state.memory.filter((entry) => !earlier.includes(entry));
      const entry = { id: `tm_${randomUUID().slice(0, 8)}`, scope: "team", memberId: "", text: cleanMemoryText(text), authorId: memberId, authorName: patch.name, source: "rename", formerNames: [...formerNames, previousName], createdAt: new Date().toISOString() };
      state.memory.push(entry);
      return entry;
    });
  }

  async function callTool(session, name, args, operationId) {
    if (!record(args)) return failure("Arguments must be an object.");
    const schema = TOOLS.find(tool => tool.name === name)?.inputSchema;
    const errors = validateArgs(schema, args);
    if (errors.length) return failure(errors.join("; "));
    const operation = { ...session, operationId };
    try {
      if (name === "squad_suggest_teammate" || MANAGED_MANAGEMENT_TOOLS.some(tool => tool.name === name)) {
        const assertCurrent = () => {
          const current = byToken.get(session.token);
          if (!current?.active || current.runId !== session.runId) throw new TeamError('This member has no active Squad turn.', 401);
        };
        if (name === "squad_suggest_teammate") {
          if (!suggestTeammate) throw new TeamError("Teammate suggestions are unavailable in this runtime.");
          return text(await suggestTeammate(args, operation, assertCurrent));
        }
        if (!manageMembers) throw new TeamError('Member management is unavailable in this runtime.');
        return text(await manageMembers(name, args, operation, assertCurrent));
      }
      switch (name) {
        case "squad_save_recipe": {
          if (!recipes) throw new TeamError("Recipes are unavailable in this runtime.");
          const roster = await members();
          if (args.member_id && !roster.some((member) => member.id === args.member_id && !member.removed)) throw new TeamError("That member is not in this Squad. Use an id from squad_team.");
          const savedBy = roster.find((member) => member.id === session.memberId)?.name || "A Squad member";
          const role = String(roster.find((member) => member.id === session.memberId)?.role || "");
          const recipe = await recipes.save({ name: args.name, prompt: args.prompt, description: args.description, memberId: args.member_id || null, evidence: args.evidence, savedBy, savedById: session.memberId, source: /chief of staff/i.test(role) ? "chief-of-staff" : "member" });
          return text({ recipe, note: "Saved under Recipes. Tell the person in one line." });
        }
        case "squad_list_recipes": {
          if (!recipes) throw new TeamError("Recipes are unavailable in this runtime.");
          return text({ recipes: (await recipes.list()).filter((recipe) => recipeVisibleTo(recipe, session.memberId)).map(({ id, name, prompt, memberId, savedBy, evidence }) => ({ id, name, prompt, memberId, savedBy, evidence })) });
        }
        case "squad_report_bug":
        case "squad_give_feedback": {
          if (!reportFeedback) throw new TeamError("Reporting to Autohand is unavailable in this runtime.");
          const reporter = (await members()).find((member) => member.id === session.memberId)?.name || "A Squad member";
          return text(await reportFeedback({ ...args, kind: name === "squad_report_bug" ? "bug" : "feedback", reporter }));
        }
        case "squad_member_data":
        case "squad_member_files": {
          if (!ownedData) throw new TeamError("Owned member data is unavailable in this runtime.");
          const snapshot = await ownedData.repository.snapshot({ agentIds: [session.memberId] });
          const member = snapshot.manifest.agents[0];
          return text(name === "squad_member_files" ? { files: member.files } : member);
        }
        case "squad_export_member": {
          if (!ownedData) throw new TeamError("Owned member backups are unavailable in this runtime.");
          const saved = await ownedData.createBackup({ format: args.format || "json", memberIds: [session.memberId] });
          return text({ backupId: saved.id, format: saved.format, bytes: saved.bytes, memberCount: saved.memberCount, omissions: saved.omissions, downloadUrl: saved.downloadUrl,
            note: "Your backup is ready for the person in Squad. This turn does not receive an operator credential or account-wide backup authority." });
        }
        case "squad_models": {
          if (!getModels) throw new TeamError("Engine discovery is unavailable in this runtime.");
          return text(await getModels(session.memberId, args));
        }
        case "squad_set_fallbacks": {
          if (!setFallbacks) throw new TeamError("Fallback editing is unavailable in this runtime.");
          const receipt = await setFallbacks(session.memberId, args.fallbacks);
          addReceipt(session, receipt);
          return text(receipt);
        }
        case "squad_avatars": {
          // A page of 40 keeps the reply small; the person's words usually
          // name a kind of bird, so a query is the normal way in.
          const found = searchBirds(args.query || "");
          const size = 40;
          const page = Math.max(1, Number(args.page) || 1);
          const birds = found.slice((page - 1) * size, page * size).map((bird) => ({ id: bird.id, name: bird.label, ...(bird.aliases?.length ? { alsoKnownAs: bird.aliases } : {}) }));
          return text({ birds, total: found.length, page, pages: Math.max(1, Math.ceil(found.length / size)), castSize: BIRDS.length, note: found.length ? "Pass an id to squad_set_avatar." : "No bird matched; try a shorter name or no query." });
        }
        case "squad_set_avatar": {
          if (!setAvatar) throw new TeamError("Avatar changes are unavailable in this runtime.");
          const receipt = await setAvatar(session.memberId, args.bird);
          addReceipt(session, receipt);
          return text({ bird: receipt.bird, avatar: receipt.patch.avatar, revision: receipt.profileRevision, message: receipt.message, note: "Saved. The person sees the new face everywhere in Squad." });
        }
        case "squad_team": {
          const { self, others } = await teammates(session.memberId);
          const rows = await Promise.all(others.map(async (member) => ({ id: member.id, name: member.name, role: member.role || "", description: member.description || "", skills: member.skills || [], projects: member.projects || [], engine: member.engine || "", working: await isBusy(member.id).catch(() => false) })));
          return text({ you: { id: self.id, name: self.name, role: self.role || "" }, teammates: rows });
        }
        case "squad_message": {
          const body = String(args.message || "").trim();
          if (!body) return failure("Say what you need from them in message.");
          if (body.length > 8000) return failure("Keep the message under 8000 characters; link to files for the rest.");
          if (session.depth >= TEAM_MAX_DEPTH) return failure("This conversation is already several teammates deep. Finish the work yourself and report back.");
          const { self, others } = await teammates(session.memberId);
          const { member: to, reason } = resolveTeammate(args.to, others);
          if (!to) return failure(`Not sent: ${reason}.`);
          if (session.ancestorIds.includes(to.id)) return failure("You are already answering this teammate's delivery. Return your answer or clarification as this turn's final text; Squad sends it back automatically. Queuing another message to a waiting sender can create a cycle.");
          const delivery = await store.addDelivery({ fromId: self.id, fromName: self.name, toId: to.id, toName: to.name, message: body, runId: "", fromRunId: session.runId, requestId: args.request_id || operationId });
          addReceipt(session, { id: `team-message-${delivery.id}`, type: "team_message", actorId: self.id, status: "applied", deliveryId: delivery.id, toId: to.id, message: `Asked ${to.name}.` });
          const wait = Math.max(0, Math.min(session.maxWaitSeconds ?? TEAM_TRANSPORT_WAIT_SECONDS, Number.isFinite(Number(args.wait_seconds)) ? Number(args.wait_seconds) : TEAM_WAIT_SECONDS));
          if (delivery.duplicate && !["queued", "running"].includes(delivery.status)) return text({ deliveryId: delivery.id, duplicate: true, ...deliveryView(delivery, to.name), requestedWaitSeconds: args.wait_seconds ?? TEAM_WAIT_SECONDS, effectiveWaitSeconds: wait });
          const task = delivery.duplicate ? live.get(delivery.id) : startDelivery(delivery, { from: self, to, session: operation, channel: session.channel });
          let timeout;
          let settled;
          try { settled = wait && task ? await Promise.race([task, new Promise(resolve => { timeout = setTimeout(() => resolve(null), wait * 1000); })]) : null; }
          finally { clearTimeout(timeout); }
          if (settled) await store.updateDelivery(delivery.id, { readAt: new Date().toISOString() });
          return text({ deliveryId: delivery.id, ...deliveryView(settled || delivery, to.name), requestedWaitSeconds: args.wait_seconds ?? TEAM_WAIT_SECONDS, effectiveWaitSeconds: wait });
        }
        case "squad_teach": {
          if (session.depth >= TEAM_MAX_DEPTH) return failure("This conversation is already several teammates deep. Save your own learning and report back without rebroadcasting.");
          const lesson = cleanMemoryText(args.text);
          const { self, others } = await teammates(session.memberId);
          const recipients = args.recipients ? args.recipients.map(name => {
            const { member, reason } = resolveTeammate(name, others);
            if (!member) throw new TeamError(`Not shared: ${reason}.`);
            return member;
          }) : others;
          const unique = [...new Map(recipients.map(member => [member.id, member])).values()];
          if (unique.some(member => session.ancestorIds.includes(member.id))) return failure("You are answering a teammate's delivery. Return your lesson or clarification as final text instead of broadcasting it back to a waiting sender. Choose other recipients explicitly for new work.");
          const memory = await store.remember({ text: lesson, scope: "team", authorId: self.id, authorName: self.name, source: "teaching" });
          emit("team.memory.changed", { memberId: self.id, id: memory.id });
          const deliveries = [];
          for (const to of unique) {
            const message = `Lesson shared by ${self.name}: ${lesson}\n\nThis lesson is already saved in Squad's shared team memory. Apply it when relevant to your work and briefly tell ${self.name} what it changes for your role. Do not rebroadcast it.`;
            const delivery = await store.addDelivery({ fromId: self.id, fromName: self.name, toId: to.id, toName: to.name, message, runId: "", fromRunId: session.runId, requestId: `${args.request_id || operationId}:${to.id}` });
            if (!delivery.duplicate) startDelivery(delivery, { from: self, to, session: operation, channel: session.channel });
            deliveries.push({ to: to.name, deliveryId: delivery.id, ...deliveryView(delivery, to.name) });
          }
          addReceipt(session, { id: `team-teaching-${operationId}`, type: "team_teaching", actorId: self.id, status: "applied", memoryId: memory.id, deliveryIds: deliveries.map(item => item.deliveryId), message: `Saved the lesson for the team; ${deliveries.length} teammate ${deliveries.length === 1 ? "delivery" : "deliveries"} recorded.` });
          return text({ memoryId: memory.id, saved: !memory.duplicate, deliveries, note: "The lesson is saved. Report each delivery's state; collect answers with squad_replies before claiming teammates replied." });
        }
        case "squad_requests": {
          if (!memberRequests) throw new TeamError("Requests are unavailable in this runtime.");
          const rows = (await memberRequests(session.memberId)).slice(0, 20);
          return text({ requests: rows.map((row) => ({ request_id: row.id, change: row.summary, status: row.status === "pending" ? "waiting" : row.status, asked_at: row.createdAt, ...(row.decidedAt ? { answered_at: row.decidedAt, result: row.result } : {}) })) });
        }
        case "squad_replies": {
          const { replies, waiting } = await store.takeReplies(session.memberId);
          return text({ replies: replies.map((delivery) => ({ deliveryId: delivery.id, ...deliveryView(delivery, delivery.toName) })), stillWorking: waiting });
        }
        case "squad_remember": {
          const { self } = await teammates(session.memberId);
          const scope = args.scope === "me" || args.scope === "private" ? "member" : args.scope === "project" ? "project" : "team";
          const library = memoryLibrary?.();
          const entry = library
            ? await library.remember({ text: args.text, scope: args.scope === "me" || args.scope === "private" || args.scope === "project" ? args.scope : "team" }, actorOf(session))
            : await store.remember({ text: args.text, scope, memberId: session.memberId, workspace: session.workspace, authorId: self.id, authorName: self.name });
          emit("team.memory.changed", { memberId: session.memberId, id: entry.id });
          addReceipt(session, { id: `team-memory-${entry.id}`, type: "team_memory", actorId: self.id, status: "applied", memoryId: entry.id, scope, message: entry.duplicate ? "" : `Remembered${scope === "team" ? " for the team" : ""}: ${entry.text}` });
          return text({ saved: !entry.duplicate, alreadyKnown: Boolean(entry.duplicate), id: entry.id, scope: scope === "member" ? "me" : scope, text: entry.text, ...(scope === "member" && entry.origin && args.scope === "me" ? { readBy: `the other members of ${entry.origin.channelName || "this channel"}` } : {}) });
        }
        case "squad_recall": {
          const library = memoryLibrary?.();
          if (library) {
            const result = await library.list({ actor: actorOf(session), query: args.query, limit: 60 });
            const memories = memoryToolRecords(result.records);
            return text({ memories, total: result.total, hasMore: memories.length < result.total, note: "Use squad_search_memory to narrow results and squad_read_memory for complete text.", warnings: result.warnings.slice(0, 8), search: result.index.available ? "turbovec-local-text" : "keyword-only" });
          }
          const query = String(args.query || "").toLowerCase().split(/\s+/).filter(Boolean);
          const memory = (await store.memoryFor(session.memberId, session.workspace)).filter((entry) => query.every((word) => entry.text.toLowerCase().includes(word)));
          return text({ memories: memory.map((entry) => ({ id: entry.id, scope: entry.scope === "member" ? "me" : entry.scope, ...(entry.workspace ? { workspace: entry.workspace } : {}), text: entry.text, savedBy: entry.authorName || "", at: entry.updatedAt || entry.createdAt })) });
        }
        case "squad_forget": {
          const library = memoryLibrary?.();
          const entry = library ? await library.forget(String(args.id || ""), actorOf(session)) : await store.forget(String(args.id || ""), { actorId: session.memberId });
          emit("team.memory.changed", { memberId: session.memberId, id: entry.id });
          return text({ removed: entry.id, text: entry.text });
        }
        case "squad_set_profile": {
          const receipt = await runAction("profile", { ...args, op: "set" }, operation);
          addReceipt(session, receipt);
          if (receipt?.status !== "applied") return failure(receipt?.message || "Profile not changed.");
          // The rename reaches team memory from the member copy's own
          // update (renamed, below), which every way of renaming passes.
          // Live run, 2026-10-16: a Codex member renamed itself and then also
          // saved the rename with squad_remember, so the team read it twice.
          return text({ changed: Object.keys(receipt.patch || {}), patch: receipt.patch, revision: receipt.profileRevision, message: receipt.message, note: receipt.patch?.name ? "Squad has already told your teammates the new name; do not save it again." : "" });
        }
        case "squad_schedule": {
          const receipt = await runAction("schedule", { ...args, type: "schedule" }, operation);
          addReceipt(session, receipt);
          if (!receipt || ["failed", "blocked"].includes(receipt.status)) return failure(receipt?.message || "The schedule was not recorded.");
          return text({ status: receipt.status, routineId: receipt.routineId || null, message: receipt.message, note: receipt.status === "confirmed" ? "This automation is saved and enabled. Confirm its schedule to the person; do not ask for approval again or add a blocked task." : "This is a proposal or draft. Describe the saved state; it is not active yet." });
        }
        case "squad_get_profile": {
          if (!getProfile) return failure("Profile reading is unavailable in this runtime.");
          return text(await getProfile(session.memberId));
        }
        case "squad_update_memory": {
          const library = memoryLibrary?.();
          const entry = library ? await library.update(args.id, args.text, actorOf(session)) : await store.updateMemory(args.id, args.text, { actorId: session.memberId });
          emit("team.memory.changed", { memberId: session.memberId, id: entry.id });
          return text({ updated: entry.id, text: entry.text, scope: entry.scope });
        }
        case "squad_dream_log": {
          const log = dreams?.();
          if (!log) return failure("Dreaming is not available in this Squad.");
          const record = await log.record(session.memberId);
          return text({ settings: record.settings, checkpoint: record.checkpoint || null, notes: Object.keys(record.notes), runs: record.runs.slice(0, args.limit || 5) });
        }
        case "squad_search_memory":
        case "squad_memory_graph":
        case "squad_read_memory":
        case "squad_share_memory":
        case "squad_relate_memories":
        case "squad_organize_memory": {
          const library = memoryLibrary?.();
          if (!library) return failure("The collected memory library is unavailable in this runtime.");
          const actor = actorOf(session);
          if (name === "squad_read_memory") return text(await library.get(args.id, actor));
          if (name === "squad_share_memory") return text(await library.share(args.id, args.teammate_id, actor, args.revoke === true));
          if (name === "squad_relate_memories") return text(await library.relate(args, actor));
          if (name === "squad_organize_memory") { const { id, ...patch } = args; return text(await library.curate(id, patch, actor)); }
          const result = await library.list({ actor, query: args.query, limit: name === "squad_search_memory" ? args.limit || 10 : 200, similarity: name === "squad_memory_graph" && args.similarity === true });
          const memories = memoryToolRecords(result.records, name === "squad_memory_graph" ? 10_000 : 14_000);
          const ids = new Set(memories.map(item => item.id));
          const links = result.links.filter(item => ids.has(item.from) && ids.has(item.to)).slice(0, 30).map(({ id, from, to, relation, evidence, derived }) => ({ id, from, to, relation, evidence: clip(evidence, 160), derived }));
          return text({ memories, groups: result.groups.slice(0, 30), ...(name === "squad_memory_graph" ? { links } : {}), total: result.total, hasMore: memories.length < result.total, note: "Excerpts are bounded. Use squad_read_memory for complete text.", warnings: result.warnings.slice(0, 8), search: result.index.available ? "turbovec-local-text" : "keyword-only" });
        }
        case "squad_publish_artifact": {
          if (!artifacts) return failure("The artifact library is unavailable in this runtime.");
          const artifact = await artifacts.publish(args, session);
          addReceipt(session, { id: artifact.id, type: "artifact", actorId: session.memberId, status: "applied", artifactId: artifact.id, message: `[${artifact.title.replace(/[\[\]]/g, '')}](${artifact.href})` });
          return text(artifact);
        }
        case "squad_channels": return text({ channels: await channels.list(session.memberId) });
        case "squad_channel_messages": return text(await channels.read(session.memberId, args));
        case "squad_post_channel": return text(await channels.post(session.memberId, { ...args, request_id: args.request_id || operationId }));
        case "squad_create_channel": {
          const receipt = await runAction("create_channel", args, operation);
          addReceipt(session, receipt);
          if (!receipt || ["failed", "blocked"].includes(receipt.status)) return failure(receipt?.message || "Channel not created.");
          return text({ status: receipt.status, channelId: receipt.channelId || null, proposalId: receipt.id, message: receipt.message });
        }
        case "squad_propose_team": {
          const receipt = await runAction("team", args, operation);
          addReceipt(session, receipt);
          if (!receipt || ["failed", "blocked"].includes(receipt.status)) return failure(receipt?.message || "The team was not proposed.");
          return text({ status: receipt.status, proposalId: receipt.id, team: receipt.proposal?.name || "", members: (receipt.proposal?.members || []).map((member) => `${member.name} (${member.role})`), message: receipt.message, note: "The person now sees this roster under your reply with a Create team button. Nothing exists until they confirm; say that in one sentence, do not repeat the roster or quote the proposal id, and do not try to create members any other way." });
        }
        case "squad_reply_email": {
          if (!replyEmail) return failure("Email replies are unavailable in this runtime.");
          const urgency = normalizeUrgency(args.urgency);
          const rule = normalizeEmailPolicy(await emailPolicyFor?.(session.memberId))[urgency];
          if (rule === "tell") return failure(`The person's rule for ${urgency} email is "Just tell me": do not reply. Tell them who wrote, what they want and what you suggest.`);
          if (rule === "approve") {
            if (!askPerson) return failure("The person must approve this reply, and questions are unavailable here. Put the draft in your message instead.");
            const outcome = await askPerson({ runId: session.runId, memberId: session.memberId, question: `Send this ${urgency} email reply?\n\n${args.text}`, options: ["Send", "Don't send"] });
            if (outcome?.status !== "answered" || outcome.answer !== "Send") return text({ status: "not_sent", reason: outcome?.status === "answered" ? "The person chose not to send it." : "The person did not answer. Put the draft in your message." });
          }
          try {
            const sent = await replyEmail({ memberId: session.memberId, emailId: args.email_id, text: args.text });
            return text({ status: "sent", to: sent?.to, from: sent?.from, approvedBy: rule === "approve" ? "the person" : "the person's rules" });
          } catch (error) { return failure(`Not sent: ${error?.message || error}`); }
        }
        case "squad_ask": {
          if (!askPerson) return failure("Questions to the person are unavailable in this runtime.");
          const outcome = await askPerson({ runId: session.runId, memberId: session.memberId, question: args.question, options: args.options || [] });
          if (outcome?.status === "answered") return text({ status: "answered", answer: outcome.answer });
          return failure(`The person did not answer (${outcome?.reason || "no answer"}). Finish your reply with the question; they answer in their next message.`);
        }
        case "squad_read_chat": {
          if (!chats?.read) return failure("Saved chats are unavailable in this runtime.");
          const record = await chats.read(session.memberId, String(args.chat_id || "")).catch(() => null);
          const transcript = savedChatTranscript(record);
          if (!transcript) return failure("No saved chat with that id belongs to you; the ids are in the 'Earlier conversations' list.");
          return text(transcript);
        }
        case "squad_assign_task": {
          if (!assignTask) return failure("Task assignment is unavailable in this runtime.");
          if (session.depth >= TEAM_MAX_DEPTH) return failure("Finish this work yourself instead of assigning further tasks.");
          const { self, others } = await teammates(session.memberId);
          const { member: to, reason } = resolveTeammate(args.to, others);
          if (!to) return failure(`Not assigned: ${reason}.`);
          if (session.ancestorIds.includes(to.id)) return failure("Return your result to this teammate instead of assigning work back to a waiting sender.");
          const receipt = await assignTask({ from: self, to, title: args.title, detail: args.detail || "", requestId: args.request_id, depth: session.depth + 1, ancestorIds: [...session.ancestorIds, self.id] });
          addReceipt(session, { ...receipt, id: `assigned-${receipt.taskId}`, actorId: self.id, type: "task_assignment", message: `Assigned ${args.title} to ${to.name} (${receipt.status}).` });
          return text(receipt);
        }
        case "squad_work_plan": return getWorkPlan ? text({ tasks: await getWorkPlan(session.memberId) }) : failure("The work plan is unavailable in this runtime.");
        case "squad_task": {
          const edits = (planEdits.get(session.runId) || 0) + 1;
          planEdits.set(session.runId, edits);
          if (edits > PLAN_EDITS_PER_TURN) return failure(`Your plan has been edited ${PLAN_EDITS_PER_TURN} times in this reply and no other work was done. Do the task itself now (read the files, run the checks, write the answer) and update the plan once something is actually finished.`);
          const receipt = await runAction("task", args, operation);
          addReceipt(session, receipt);
          if (!receipt || ["failed", "blocked"].includes(receipt.status)) return failure(receipt?.message || "Task not changed.");
          return text({ status: receipt.status, taskId: receipt.taskId, message: receipt.message });
        }
        default:
          return failure("This team tool is not available through Squad.");
      }
    } catch (error) {
      return failure(error?.message || "The team request failed.");
    }
  }

  async function dispatch(token, request) {
    const registered = typeof token === "string" ? byToken.get(token) : null;
    const session = registered && { ...registered, channel: registered.channel && { ...registered.channel } };
    if (!session) throw new TeamError("Team session has expired.", 401);
    if (!record(request) || request.jsonrpc !== "2.0" || typeof request.method !== "string") throw new TeamError("Invalid team request.");
    if (request.method === "initialize") {
      return { protocolVersion: ["2024-11-05", "2025-03-26", "2025-06-18"].includes(request.params?.protocolVersion) ? request.params.protocolVersion : "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "autohand-squad-team", version: SERVER_VERSION } };
    }
    if (request.method === "ping" || request.method.startsWith("notifications/")) return {};
    const actor = (await members()).find(member => member.id === session.memberId && !member.removed);
    if (!actor) throw new TeamError("This member is no longer available.", 401);
    if (request.method === "tools/list") return { tools: TOOLS };
    if (request.method !== "tools/call") throw new TeamError("Unsupported team method.");
    if (!registered.active || registered.runId !== session.runId || byToken.get(token) !== registered) throw new TeamError("This member has no active Squad turn.", 401);
    const name = request.params?.name;
    if (!TEAM_TOOL_NAMES.includes(name)) throw new TeamError("This team tool is not available through Squad.", 403);
    const operationId = `${session.runId}:${String(request.id ?? randomUUID())}`;
    return callTool(session, name, request.params?.arguments ?? {}, operationId);
  }

  function closeMember(memberId) {
    for (const [key, session] of sessions) if (session.memberId === memberId) {
      sessions.delete(key); byToken.delete(session.token);
    }
  }

  return {
    store,
    tools: TOOLS,
    openWork,
    // Discovery can warm a process without granting or retargeting a live turn.
    prepareMember: input => openWork({ ...input, prepareOnly: true }),
    takeReceipts,
    dispatch,
    closeMember,
    finishWork: runId => {
      for (const [key, session] of sessions) if (session.runId === runId) {
        session.active = false;
        session.ownerTurn = false;
        // A per-work scope goes with its turn; a thread scope ("thread:…")
        // outlives it so the thread's warm engine session keeps the same
        // managed server token (ADR-0161 §2.5).
        if (session.scope && !session.scope.startsWith("thread:")) { sessions.delete(key); byToken.delete(session.token); }
      }
    },
    recover: () => store.recover(),
    pending: () => [...live.keys()],
    // The person's own edits from the app go through these.
    remember: (input) => store.remember({ ...input, text: cleanMemoryText(input?.text), source: "person" }),
    updateMemory: (id, text) => store.updateMemory(id, text, { person: true }),
    renamed: async (memberId, previousName, patch) => {
      const entry = await renameMemory(memberId, previousName, patch);
      emit("team.memory.changed", { memberId, id: entry.id });
      return entry;
    },
    forget: (id) => store.forget(id, { person: true }),
    close: () => { sessions.clear(); byToken.clear(); receipts.clear(); },
  };
}
