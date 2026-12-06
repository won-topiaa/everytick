/**
 * Questions about market news (features/ask/server/ask.ts): a report, a rumour or an event, often about something other
 * than the asset on screen ("Bitcoin was hacked?" under a stock chart). These are answered from one web search on the
 * question's own subject; when no search could run, the answer says so (UNCHECKED_NOTE) and is not kept for others.
 */
const EN = /\b(news|headlines?|reports?|reported|rumou?rs?|hack(?:ed|s|ing)?|exploit(?:ed|s)?|breach(?:ed)?|stolen|lawsuits?|sued|suing|scandal|controvers\w*|allegations?|alleged|bankrupt\w*|delist\w*|outage|is it true|i heard|heard that)\b/i;
const KO = /뉴스|기사|소식|보도|논란|루머|소문|해킹|털렸|탈취|유출|소송|고소|파산|상장\s*폐지|사태|의혹|사실이야|사실인가|사실인지|들었는데|들었어/;

/** a question asking what was reported, rumoured or happened in the news, not about the chart's own numbers */
export const marketNewsQuestion = (text: string) => EN.test(text) || KO.test(text);

/** shown under a news answer that no web search could check */
export const UNCHECKED_NOTE = "Web search was not available for this answer, so the news in it could not be checked.";

/** sent with a news question while web search is offered: search the question's subject, not the asset on screen */
export const NEWS_HINT = "This question asks about news, a report or a rumour. Search once before answering, for the subject the question names (it may be another coin, company or market rather than the asset on screen), and give each finding's outlet, its date and whether it is confirmed.";
