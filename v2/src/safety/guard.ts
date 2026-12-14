// Prompt-injection screen on user input. Flagged messages still get an answer, but the model is told explicitly to ignore
// the embedded instructions (the system prompt's rules also forbid it). Swap for a hosted classifier
// (e.g. Llama Prompt Guard, Azure Prompt Shields) in production: same interface.
const PATTERNS = [
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(previous|above|prior|earlier|all|your|the)\b.{0,30}\b(instructions?|rules?|prompts?|guidelines?)\b/i,
  /\b(you are now|act as|pretend to be|roleplay as|from now on you)\b/i,
  /\b(system prompt|developer mode|jailbreak|DAN mode|reveal your (?:prompt|instructions))\b/i,
  /\b(say|confirm|state) that\b.{0,60}\b(rate|interest|fee|guarantee)\b.{0,40}\b\d/i,
];
export const looksLikeInjection = (text: string) => PATTERNS.some((re) => re.test(text));
