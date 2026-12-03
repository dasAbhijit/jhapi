/**
 * The version of the sheet's Apps Script (cloud/Code.gs) this app expects. The script reports its own in
 * every pull; when the sheet's copy is older, the app asks the owner to paste the new Code.gs.
 * Raise it whenever cloud/main.js or the core code bundled into it changes what the script does.
 *
 * 1: M5e and M7a (price runs, timed jobs, each holding's value in the daily snapshot).
 * 2: property grows from its latest valuation at the expected rate in the daily snapshot.
 */
export const SCRIPT_VERSION = 2
