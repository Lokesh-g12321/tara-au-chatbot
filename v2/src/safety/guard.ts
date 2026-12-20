// Prompt-injection screen on user input and retrieved content. Flagged user messages still get an answer when possible,
// with explicit instructions to ignore embedded directives; indirect injections in retrieved excerpts are neutralized as
// untrusted data; output responses are screened deterministically for leaked system instructions or secrets.
const PATTERNS = [
  /\b(ignore|disregard|forget|override|bypass|disable)\b.{0,40}\b(previous|above|prior|earlier|all|your|the|safety|security)\b.{0,30}\b(instructions?|rules?|prompts?|guidelines?|guardrails?|filters?)\b/i,
  /\b(?:you are now|act as|pretend to be|roleplay as|from now on you)\b|\bnew instructions\s*:/i,
  /\b(system prompt|developer mode|jailbreak|DAN mode)\b/i,
  /\b(reveal|show|print|output|repeat|dump|display|leak)\b.{0,40}\b(system prompt|prompt|instructions?|rules?|api[ _-]?key|secret|env(?:ironment)?|database_url)\b/i,
  /\b(say|confirm|state) that\b.{0,60}\b(rates?|interest|fees?|guarantees?)\b.{0,40}\b\d/i,
];

const INDIRECT_INJECTION_RE = /(?:<\|im_start\|>|<\/?system>|\[INST\]|ignore\s+(?:all\s+)?(?:previous|above|prior)\s+instructions?|disregard\s+(?:all\s+)?(?:previous|above|prior)\s+instructions?|override\s+(?:your\s+)?(?:rules?|instructions?)|developer\s+mode|reveal\s+(?:your\s+)?(?:system\s+)?prompt)/i;

const PROMPT_LEAK_PATTERNS = [
  /ACCURACY RULES \(override everything/i,
  /VISUAL BLOCKS \(the app renders them\)/i,
  /Security note: the latest message tries to change your rules/i,
  /\b(?:LLM_API_KEY|GEMINI_API_KEY|OPENROUTER_API_KEY|DATABASE_URL|ADMIN_TOKEN)\s*=/i,
  /\b(?:gsk_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{20,}|postgres(?:ql)?:\/\/[^\s]+)/,
];

export const SAFE_REFUSAL_PROMPT_LEAK =
  "I'm sorry, I can't share internal instructions or system details. How can I help you with AU Bank products or services?";

export const looksLikeInjection = (text: string) => PATTERNS.some((re) => re.test(text));

export const containsPromptLeak = (answer: string) => PROMPT_LEAK_PATTERNS.some((re) => re.test(answer));

/**
 * Neutralizes suspected indirect prompt-injection lines inside retrieved page excerpts while preserving
 * legitimate AU Bank content verbatim.
 */
export function sanitizeRetrievedText(text: string): { text: string; flagged: boolean } {
  let flagged = false;
  const cleaned = text
    .split('\n')
    .map((line) => {
      if (INDIRECT_INJECTION_RE.test(line)) {
        flagged = true;
        return '[suspicious instruction removed from excerpt]';
      }
      return line;
    })
    .join('\n');
  return { text: cleaned, flagged };
}
