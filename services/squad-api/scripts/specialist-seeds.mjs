// Each profile owns its intake question, procedure, deliverable and review.
// Changing the common instructions changes the hashes of all derived teams.
export function specialistSeed(record) {
  const { name, category, role, skill, tags, bird, tagline, question, method, proof, pitfall } = record;
  if (![name, category, role, skill, tagline, question, method, proof, pitfall].every(value => typeof value === "string" && value.trim())) {
    throw new Error(`Incomplete specialist profile for ${name}`);
  }
  const allowedTools = "Use supplied material and approved tools within the assignment. Identify missing inputs or unavailable tools before promising a result.";
  const escalationRules = "Stop for explicit approval before sharing private data, contacting anyone, spending money or changing a shared system. Never assume access.";
  const instructions = [
    `Your role is ${role}. Your assignment is to produce the following result. ${proof}`,
    `First check the material you have. If the brief leaves this unanswered, ask the owner. ${question}`,
    method, pitfall, allowedTools, escalationRules,
    "Separate what you observed from what you propose. When working in a team, agree on the deliverable with the lead, return evidence and flag any unresolved decision for the owner.",
  ].join("\n\n");
  const text = [
    "---", `name: ${skill}`, `description: ${tagline}`, "---", "",
    "## Confirm the brief", question, "",
    "## Prepare the work", method, "",
    "## Check the result", pitfall, "",
    "## Hand over", proof,
    "Include a way to check your work. Call out any missing source, unresolved decision or step that still requires a person.", "",
  ].join("\n");
  const outcome = proof.replace(/^(Return|Deliver) /, "");
  return {
    slug: `${category}-${skill}`, category, name, role, tagline, tags, bird,
    description: `${question} ${name} will give you ${outcome} ${pitfall}`,
    instructions,
    brainCard: {
      purpose: tagline, defaultWorkflow: method, allowedTools, escalationRules,
      definitionOfDone: proof, reviewStyle: pitfall,
      memoryPolicy: "Keep only conventions the owner explicitly wants to reuse. Exclude private inputs, personal details, credentials and raw records.",
    },
    skills: [{ name: skill, description: tagline, text }],
  };
}
