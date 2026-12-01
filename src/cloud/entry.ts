/**
 * Everything the Apps Script needs from the app's core, bundled by scripts/build-cloud.mjs into the
 * global `JhapiCore` at the top of cloud/Code.gs. One tested copy of the parsers and sheet layout
 * serves both the app and the script.
 */
export { parseEmail, findSender, SENDERS } from '../core/parsers/index'
export { checkSender } from '../core/dkim'
export { txnFromParsed, statementFromParsed, isDuplicate, mergeById, accountLabel, ruleCategory, pairTransfers, enrichFromReceipts } from '../core/records'
export {
  TXN_TAB, REVIEW_TAB, STATEMENT_TAB, LOG_TAB, RULES_TAB, TXN_HEADERS, REVIEW_HEADERS, STATEMENT_HEADERS, RULES_HEADERS, TEXT_COLUMNS,
  txnToRow, rowToTxn, reviewToRow, rowToReview, statementToRow, rowToStatement, ruleToRow, rowToRule,
  HOLDINGS_TAB, HOLDING_HEADERS, holdingToRow, rowToHolding, NETWORTH_TAB, NETWORTH_HEADERS, snapshotToRow, rowToSnapshot,
  GOALS_TAB, GOAL_HEADERS, goalToRow, rowToGoal, NAMES_TAB, NAME_HEADERS, aliasToRow, rowToAlias,
  FUND_BUYS_TAB, FUND_BUY_HEADERS, fundBuyToRow, rowToFundBuy,
} from '../core/sheetRows'
export { FUND_SENDERS, findFundSender, parseFundEmail, applyBuys } from '../core/fundBuys'
export { HOLDING_TYPES } from '../core/holdings'
export { parseAmfiNav, priceKey, priceUpdates } from '../core/prices'
export { netWorthSnapshot } from '../core/networth'
export { DEFAULT_TOP_UP_PCT } from '../core/goalPlan'
export { SCRIPT_VERSION } from '../core/version'
