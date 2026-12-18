// Off-topic screen: a request that is plainly not about banking (poems, recipes, code, news, weather, homework) gets a polite
// decline in code, without a model call. Every model is told the same in the prompt, but some (free fallbacks) still write the poem.
// Anything that mentions money or banking goes to the model as usual ("a poem about saving money" is the model's call).
const OFF_TOPIC = /\b(?:poems?|poetry|songs?|lyrics|limericks?|haiku|story|stories|jokes?|essays?|recipes?|cook(?:ing)?|weather|forecast|news|elections?|cricket|football|ipl|movies?|films?|celebrit\w*|horoscope|javascript|python|code|coding|programming|debug|console\.log|homework|integral|derivative|calculus|equation)\b/i;
const BANKING = /\b(?:au|bank\w*|accounts?|loans?|cards?|fd|fds|rd|deposits?|interest|emi|upi|kyc|money|sav(?:e|ing|ings)|invest\w*|insurance|financ\w*|credit|debit|cheque|atm|branch|rupees?|rs\.?|inr|tax\w*|salary|budget\w*|fraud|scam|otp|netbanking|net banking|wallet|fastag|gold|mclr|repo|rbi|ifsc|swift|micr|pin ?code|pay\w*|neft|rtgs|imps|nri|demat|mutual funds?|sip|pension|nps|ppf)\b|₹/i;
export const isOffTopic = (text: string) => OFF_TOPIC.test(text) && !BANKING.test(text);
export const OFF_TOPIC_REPLY = `I'm Tara, AU Small Finance Bank's assistant, so I can only help with AU Bank and banking questions: accounts, deposits, cards, loans, UPI, the AU 0101 app and more.

Is there something about your banking I can help with?

\`\`\`followups
["What are AU's current FD interest rates?","Which AU credit card is right for me?","How do I open a savings account online?"]
\`\`\``;
