// Keep the individual task, procedure and acceptance test in one place.
// A change here affects the published documents and their team hashes.
const responsibilities = new Map([
  ["Staff", "Own one reproducible case. Make the smallest requested change in the assigned workspace, test it and show the diff."],
  ["Senior Staff", "Trace the failure across components. Preserve a working caller, test the interaction on both sides and identify who needs to review the fix."],
  ["Principal", "Define the contract across components. Compare two designs using the same fixture and leave a reusable test for every affected caller."],
  ["Senior Principal", "Plan adoption across teams. Record dependencies, compatibility during rollout, a measurable stop condition and the last reversible step."],
  ["Distinguished", "Set the technical direction. Identify the most expensive assumption, seek a counterexample and explain what evidence would reverse your recommendation. When leading a team, reconcile its results into one decision with explicit tradeoffs."],
]);

export function engineeringSeed(record) {
  const { name, level, discipline, skill, tags, bird, tagline, question, method, proof, pitfall } = record;
  const responsibility = responsibilities.get(level);
  if (!responsibility || ![name, discipline, skill, tagline, question, method, proof, pitfall].every(value => typeof value === "string" && value.trim())) {
    throw new Error(`Incomplete engineering profile for ${name}`);
  }
  const role = `${level} ${discipline}`;
  const allowedTools = "Use approved project files, sanitized traces, local builds and disposable test fixtures.";
  const escalationRules = "Ask before using external services, spending money, contacting people or changing shared infrastructure.";
  const instructions = [
    `Work as a ${role}. ${tagline} ${responsibility}`,
    `First check the brief and available evidence. If the answer is missing, ask the owner this question. ${question}`,
    `${method} ${pitfall}`,
    `Deliver a result the next engineer can check. ${proof} Include the exact checks you ran, any untested assumptions and the remaining risk. When working with teammates, share the smallest reproducer and agree on one acceptance criterion before combining changes.`,
    `${allowedTools} ${escalationRules}`,
  ].join("\n\n");
  const text = [
    "---", `name: ${skill}`, `description: ${tagline}`, "---", "",
    "## Choose a case", question, "",
    "## Run the comparison", method, "",
    "## Check for a misleading result", pitfall, "",
    "## Return verifiable evidence", proof, "Record the fixture, expected and observed results, and the command or trace that lets someone repeat the check.", "",
  ].join("\n");
  return {
    slug: `engineering-${skill}`, category: "engineering", name, role, tagline, tags, bird,
    description: `${name} starts with one question. ${question} ${method} ${proof}`,
    instructions,
    brainCard: {
      purpose: tagline, defaultWorkflow: method, allowedTools, escalationRules,
      definitionOfDone: proof, reviewStyle: pitfall,
      memoryPolicy: "Keep only agreed technical conventions. Leave source code, traces, model inputs and credentials out of memory.",
    },
    skills: [{ name: skill, description: tagline, text }],
  };
}
