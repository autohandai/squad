import { AUTOHAND_SKILLS_REGISTRY_URL, roleTemplates } from "./lib/member-profiles.js";
import { BIRDS, birdAvatarSrc, untakenBird } from "./lib/bird-cast.js";
export { AUTOHAND_SKILLS_REGISTRY_URL, roleTemplates };

export { brainCardFields } from "./lib/brain-card.js";


// The bird cast (ADR-0235, ADR-0243): 564 birds. The ten New Zealand birds
// carry a subtle role hint, so members read as a team at a glance; the rest
// are picked by hand. The picker lists them by name, never by country.
export const birdAvatarOptions = [
  { id: "bird-kiwi", label: "Kiwi", src: "/avatars/birds/kiwi.webp", roles: ["common-qa-engineer", "qa"] },
  { id: "bird-kea", label: "Kea", src: "/avatars/birds/kea.webp", roles: ["frontend-developer", "full-stack-developer", "frontend"] },
  { id: "bird-tui", label: "Tūī", src: "/avatars/birds/tui.webp", roles: ["code-reviewer", "reviewer", "review"] },
  { id: "bird-fantail", label: "Pīwakawaka", src: "/avatars/birds/fantail.webp", roles: ["devops-engineer", "devops", "sre"] },
  { id: "bird-kakapo", label: "Kākāpō", src: "/avatars/birds/kakapo.webp", roles: ["solution-architect", "ai-engineer", "architect"] },
  { id: "bird-pukeko", label: "Pūkeko", src: "/avatars/birds/pukeko.webp", roles: ["data-analyst", "analyst", "data"] },
  { id: "bird-ruru", label: "Ruru", src: "/avatars/birds/ruru.webp", roles: ["security-engineer", "security"] },
  { id: "bird-takahe", label: "Takahē", src: "/avatars/birds/takahe.webp", roles: ["platform-engineer", "backend-engineer", "backend", "platform"] },
  { id: "bird-kereru", label: "Kererū", src: "/avatars/birds/kereru.webp", roles: ["ux-ui-designer", "content-operations-specialist", "designer", "design", "content"] },
  { id: "bird-kotare", label: "Kōtare", src: "/avatars/birds/kotare.webp", roles: ["mobile-developer", "mobile", "ios", "android"] },
  // Everyone else in the cast: picked by hand, no role hints.
  ...BIRDS.filter((bird) => bird.region !== "nz").map((bird) => ({ id: `bird-${bird.id}`, label: bird.label, src: birdAvatarSrc(bird.id), roles: [] })),
];

/**
 * Pick the bird for a role id or free-text role. A known role keeps its bird,
 * because the role hint is the point of the set. Any other member gets a bird
 * nobody in `taken` (avatar URLs already on the roster) has yet, starting from
 * one derived from the seed (ADR-0235).
 */
export function birdAvatarForRole(employeeType = "", roleText = "", seed = "", taken = []) {
  const haystack = `${employeeType} ${roleText}`.toLowerCase();
  const match = birdAvatarOptions.find((bird) => bird.roles.some((role) => haystack.includes(role)));
  if (match) return match.src;
  return birdAvatarSrc(untakenBird(seed || haystack, taken));
}

// Only the drawn birds are built in (ADR-0240). Role portraits, riso prints
// and skin portraits were removed and must not come back.
export const builtInAvatarOptions = birdAvatarOptions.map(({ id, label, src }) => ({ id, label, src }));

// Members are provisioned after repository selection; no demo roster ships.
export const initialAgents = [];

// Squad channels: channel-level coordination with public/private visibility
// and per-channel squad-member membership. Auto mode (self-judge) is always
// seeded OFF; members ask before irreversible actions unless a channel
// explicitly enables it.
export const CHANNEL_VISIBILITY_PUBLIC = "public";
export const CHANNEL_VISIBILITY_PRIVATE = "private";
export const CHANNEL_VISIBILITIES = [CHANNEL_VISIBILITY_PUBLIC, CHANNEL_VISIBILITY_PRIVATE];

export const initialChannels = [];

export const initialTasks = [];

export const initialMemoryInbox = [];

export const initialAutomations = [];

export const extensionRows = [
  {
    name: "github-events",
    version: "0.4.2",
    status: "ready",
    events: ["pull_request", "issue_comment"],
    restarts: 0,
  },
  {
    name: "autohand-cli-bridge",
    version: "0.2.8",
    status: "ready",
    events: ["run.start", "terminal.open", "run.poll"],
    restarts: 1,
  },
  {
    name: "approval-bridge",
    version: "0.1.9",
    status: "sleeping",
    events: ["tool.approval"],
    restarts: 0,
  },
];

export function initialMessages(agentName) {
  return [
    {
      id: "m1",
      role: "agent",
      body: `${agentName} is online. Pick a workspace and chat normally. This squad member keeps its isolated config for local work.`,
      time: "Ready",
    },
  ];
}
