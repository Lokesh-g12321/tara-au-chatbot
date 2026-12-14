// New questions (not in any test set) to check the search fixes generalise. [question, expected fact regex]
module.exports = [
  ['vetta crdit card annual fee', '2,?999'],
  ['zenth credit card fee', '7,?999'],
  ['What does the Zenith Plus card cost per year?', '4,?999'],
  ['my daughter is 15, which AU account can she open?', 'kid|minor|18'],
  ['is my kid allowed to get a debit card at AU', '10'],
  ['Is FD interest compounded quarterly at AU?', 'anniversary'],
  ['can I break my NRE fixed deposit in 6 months and still earn interest', '1 year'],
  ['what number do I message for AU WhatsApp banking', '8383838399'],
  ['till what time can I open an account on video call', '9\\s*pm'],
  ['upto how much personal loan can I get from AU', '15,?00,?000'],
  ['longest tenure for AU personal loan', 'five years|5 years'],
  ['what happens if I pay my personal loan EMI late', '3%'],
  ['maximum age for personal loan at AU', '65'],
  ['what is the min amount for personal loan processing fee', '2000'],
  ['video banking available on sundays?', 'Sunday'],
  ['personal loan foreclosure charges', '5%'],
];
