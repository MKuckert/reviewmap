/**
 * The HTML export: the web app as one file, with the report's data written into it. The page works everything
 * out again in the reader's browser from the diff, and its Content-Security-Policy allows no connections at all.
 */
import type { Config } from './config.js';
import type { ShipFinding } from './ship/types.js';
import type { Watched } from './watch.js';

export interface EmbeddedReport {
  diff: string;
  /** The .reviewmap.json that was used. */
  config: Config;
  /** Where the watched functions are, found with the files at hand. */
  watched?: Watched;
  /** What was reviewed, like "owner/app#12". */
  label: string;
  /** Link back to the pull request. */
  url?: string;
  /** Its title and description, for the scope tab. */
  task?: string;
  branches?: { base?: string; head?: string };
  /** What changed since the last human review. */
  since?: { who: string; sha: string; diff: string; files: number; unchanged: number };
  /** Why the team's rules block it. */
  blocked: string[];
  /** Launch check and "will it break?" problems in the changed files. Undefined when they didn't run. */
  checks?: { launch: ShipFinding[]; breaks: ShipFinding[] };
}

const slot = (json: string) => `<script type="application/json" id="reviewmap-data">${json}</script>`;
/** Where the data goes in the template. */
export const EMPTY_SLOT = slot('null');

/** Write the data into the template. `<` is escaped, so a diff that contains `</script>` stays data. */
export function embedReport(template: string, data: EmbeddedReport): string {
  if (template.split(EMPTY_SLOT).length !== 2) throw new Error('The report template is damaged: its data slot is missing.');
  return template.replace(EMPTY_SLOT, () => slot(JSON.stringify(data).replace(/</g, '\\u003c')));
}
