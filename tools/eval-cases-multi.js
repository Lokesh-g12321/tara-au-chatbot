// 15 multi-part questions for Tara (node tools/eval.js multi-1 --set=multi).
// Each question asks 2-4 things; `expect` has one or more patterns per part, so an answer that skips a part fails.
// Facts reuse figures already checked against the crawled au.bank.in pages (data/pages.jsonl) in eval-cases.js.
// A few also ask for a format (table, chart, short) or include a product that does not exist (that part must say so).
const C = (id, q, extra = {}) => ({ cat: 'multi', id, kind: 'fact', q, ...extra });

module.exports = [
  C('m-zenith-vetta', 'What is the Zenith credit card annual fee and how can it be waived in the first year? Also the Vetta card fee',
    { expect: ['7999', '125000|1\\.25\\s*lakh', '2999'] }),
  C('m-three-rates', 'FD rate for 5 years, RD rate for 3 months, and what is the 1 year MCLR', { expect: ['6\\.75', '4\\.75', '11\\.90?'] }),
  C('m-pl-details', 'Personal loan processing fee? what is the max tenure, and what is the age limit', { expect: ['4\\s*%', '2000', '5\\s*years|five years|60 months', '21', '65'] }),
  C('m-gold', 'Gold loan interest rate and LTV, plus the processing and valuation charges', { expect: ['12\\.99', '84', '1000', '300'] }),
  C('m-contacts', 'What is the customer care number, what is the credit card helpline, and does AU have WhatsApp banking?',
    { expect: ['1800\\s*1200\\s*1200', '1800\\s*1200\\s*1500', '8383838399'] }),
  C('m-balance', 'Minimum balance for a savings account? also is the salary account zero balance', { expect: ['10000', 'zero|no minimum'] }),
  C('m-kids', 'Who can open a Kids account and from what age does the child get a debit card? What is its daily limit?', { expect: ['18', '10', '5000'] }),
  C('m-loan-table', 'Home loan interest rate and business loan rate for 10 lakh, show them in a table', { expect: ['9\\.99', '13\\.5', '\\|\\s*:?-{3}'] }),
  C('m-senior-break', 'Senior citizen FD rate for 12 months 1 day to 15 months and what is the penalty for breaking an FD early', { expect: ['7\\.60', '1\\s*%'] }),
  C('m-cards-3', 'Tejas card annual fee, does it have a fuel surcharge waiver, and how many railway lounge visits does the Altura card give',
    { expect: ['500', '1\\s*%', '\\b8\\b|eight'] }),
  C('m-fake-card', 'What is the Diamond Elite credit card fee and what is the Zenith+ joining fee?',
    { expect: ['4999', 'could ?n.?t find|not find|no (?:AU )?(?:credit )?card (?:called|named|by)|does ?n.?t (?:appear|exist|offer)|not (?:an? )?AU|not listed|no information'], avoid: ['7999'] }),
  C('m-atm-upi', 'Daily ATM withdrawal limit on AU debit cards? and is there a UPI limit right after I register on UPI on Android', { expect: ['75000', '5000', '24'] }),
  C('m-video-short', 'Video banking timings and the documents needed for it, explain in 3 lines', { expect: ['8', '9', 'pan'], maxChars: 900 }),
  C('m-taxfd-calc', 'Tax saving FD minimum amount and lock-in, and if I put 2 lakh in FD for 3 years how much will I get', { expect: ['1000', '5\\s*years|five years', '7\\.40', '```calc'] }),
  C('m-cards-chart', 'Prathama card fee and its waiver, Laksya card fee, and compare them in a chart', { expect: ['100', '75000', '1000', '```chart'] }),
];
