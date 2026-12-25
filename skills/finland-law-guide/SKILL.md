---
name: finland-law-guide
description: Trace Finnish law in force on a date, follow amendments to preparatory works, and recover from ambiguous citations or empty Finlex searches. Use with filaw_* when a result depends on the right provision, expression, or collection.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.5"
---

## Identifiers

- `filaw_lookup_citation` returns `provision_input` for a resolved statute citation with a provision address. Pass it to `filaw_get_provision` and supply the date relevant to the question for a consolidated read. The lookup confirms the document identity. Check the provision result to establish whether the address exists on that date. For an ambiguous legacy statute number, identify the intended act from `candidates` and retain the suffix in its canonical `number`.
- For a large statute, start with `filaw_get_statute` using `outline: "chapters"` to inspect chapter and part summaries (`path`, section counts, and section ranges) without dating every section, then read a specific chapter or structural `path` (such as `part_3__chp_1`, `chp_7`, or `part_4`) via `part`. To read an annex (`liite`/`bilaga`), pass `liite 1`, `bilaga 1`, bare `liite`/`bilaga` (when sole annex), or the outline's `attachment_<n>` selector to `filaw_get_statute` `part` — `filaw_get_provision` reads numbered provisions, not annexes.
- If a section number identifies multiple provisions, take the intended chapter and section from the `filaw_get_provision` candidates or from the section `address` in `filaw_get_statute`. Use the same date or snapshot and language when comparing with the outline.
- For an exact consolidated snapshot, use a label returned by `filaw_get_statute` (such as `expression_version` or `latest_version`) or `filaw_list_amendments` (`rows[].served_version`). Keep it tied to the statute and language that supplied it. When linking a user to Finlex, use `page_url`, noting that consolidated `www.finlex.fi` pages show the latest consolidation rather than a historical `asof` or exact `version`.

## Gates

- Before stating what a provision said on a date, check its individual status in `filaw_get_provision`. On a dated read, `in_force_wording` establishes the earlier text for a future change when available. If a path is `unresolved`, report `proven_wording` separately and carry the affected paths and reasons. Treat `snapshot_wording` and `snapshot_variants` as source observations. Check `editorial_notes` (on `filaw_get_provision` and chapter/part `filaw_get_statute` reads) for Finlex editorial remarks such as replacing/repealing notices, corrigenda, or temporary validity notes—keep them distinct from statutory wording. Use each path's `evidence`, and follow `commencement_label` into `commencement_blocks` when present — or pass it in `commencement_labels` to `filaw_get_statute` (`part: "entry_into_force"`) to inspect that block in another snapshot or language without reading all blocks. Read the published transition before applying a date to the provision. Amendment rows describe recorded dates and status today, so use the provision evidence for the requested date.
- On an amending act read with `collection: "as_enacted"`, read the outline's `enacting_clause` for the full operative list of repeals, substitutions, and insertions; the chapter body shows only substituted or inserted provisions.
- Before numbering a subsection in an amending act read with `as_enacted`, check for `– – –`. It marks parts the act leaves out, and a subsection printed after one has no `(n)` label and no numeric address. Never count its position. Read the whole section, then place the subsection in the amended statute's consolidated text.
- Before reporting a record absent, check the requested language, the collection, and the source's coverage in `filaw_list_reference`. Finlex Open Data searches metadata, including titles and exact keyword labels. For an empty decision search, take a keyword from `filaw_get_decision` on a related case. Default `order: "number"` pages start with the oldest, so narrow `start_year`/`end_year` (or use `issued_on` for an exact issue date) when browsing recent years, or set `order: "recently_changed"` for newest Finlex record changes first (noting `modified` is when Finlex last changed the record, not when the document was enacted or decided). Continue a search with `next_cursor` and the same filters. A historical summary or PDF-only proposal may establish a published record even when selectable full text is unavailable.

## Workflows

For a court headnote, pass a returned `cited_provisions[].provision_input` to `filaw_get_provision` to read the cited addresses on the decision date. Check the court’s reasoning for the date relevant to the facts before treating that wording as the law it applied.

To trace legislative history, pass a chapter and section such as `7:3` to `filaw_list_amendments` as `provision`. Check `unscoped_rows` before drawing a conclusion from an empty result. When a dated provision already identifies a controlling `act`, look for that number in the unfiltered amendment list if the editorial-note filter misses it. Use the row's `preparatory_works` for the amendment or `filaw_get_statute`'s `preparatory_works` for the original act. Pass the HE or RP number to `filaw_get_government_proposal`. Reuse an outline's heading `selector` with the same proposal expression and language.
