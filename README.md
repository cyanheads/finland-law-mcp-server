<div align="center">
  <h1>@cyanheads/finland-law-mcp-server</h1>
  <p><b>Search and read Finnish statutes, court decisions, and government proposals from Finlex, resolve citations, and trace amendments via MCP. STDIO or Streamable HTTP.</b>
  <div>10 Tools</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.6.0-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/finland-law-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/finland-law-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/finland-law-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/finland-law-mcp-server/releases/latest/download/finland-law-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22finland-law-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Ffinland-law-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://finland-law.caseyjhand.com/mcp](https://finland-law.caseyjhand.com/mcp)

</div>

---

## Overview

Finnish legislation, case law, and preparatory works from Finlex Open Data, in Finnish and Swedish. Search statutes, government proposals, and decisions from the Supreme Court (KKO), Supreme Administrative Court (KHO), Labour Court (TT), and Market Court (MAO). Resolve written citations to exact documents. Read a statute as enacted, as consolidated, or as in force on a date, and trace its amendments to their government proposals. Runs as a stdio process, a local Streamable HTTP server, or the public hosted endpoint above.

### Tools

The [Finland law guide](skills/finland-law-guide/SKILL.md) explains how to trace a provision from its citation to wording in force on a date, its amending act, and the corresponding government proposal. MCP clients can also read `skill://finland-law-guide/SKILL.md`.

| Tool | Description |
|:---|:---|
| `filaw_search_statutes` | Find consolidated or as-enacted statutes by title, keyword, type, Statute Book category, year, issue date, or in-force status |
| `filaw_search_decisions` | Find KKO, KHO, TT, and MAO decisions by court, collection, diary number, exact keyword, year, or issue date |
| `filaw_search_government_proposals` | Find government proposals by title, year, or issue date |
| `filaw_lookup_citation` | Resolve statute, government proposal, and court decision citations, with cited provisions ready for `filaw_get_provision` |
| `filaw_get_statute` | Read a statute's metadata and outline (`sections` or `chapters`), one chapter or structural part, an annex, or its entry-into-force provisions |
| `filaw_get_provision` | Read up to ten provisions as enacted, in an adopted consolidation, or as in force on a date |
| `filaw_list_amendments` | List a statute's amending acts with commencement dates, transitional text, and preparatory works |
| `filaw_get_decision` | Read court decisions in full, as a heading outline, or by published section or heading part |
| `filaw_get_government_proposal` | Read a government proposal's outline, one heading, or a section rationale, or get its PDF link |
| `filaw_list_reference` | List citation syntax, collections, accepted filters, and coverage limits |

## Capability reference

### `filaw_search_statutes` <sub>tool</sub>

- `title` (case-insensitive Finnish or Swedish substring; write `å, ä, ö` as published), `keyword` (exact, case-sensitive Finlex label), `statute_type` (`act`, `decree`, `decision`, and `announcement` accept case-insensitive Finnish aliases `laki`, `asetus`, `päätös`, and `ilmoitus`), and `in_force`, plus the shared search filters under [Features](#features). Other type slugs go directly to Finlex. Check `filaw_list_reference` when an unlisted type returns no matches.
- `collection` is `consolidated` (default) or `as_enacted` for the Statute Book; `in_force` works only on `consolidated` and fails as `unsupported_in_force_filter` otherwise
- For Statute Book acts, `category` accepts `new_statute` or `amending_statute`. An empty first page retries once with the keyword's first letter capitalized and/or repeated/non-standard title whitespace collapsed to single spaces (with a notice when a retry matches). On the last page of a multi-word consolidated `title` search, a notice warns that embedded line breaks or non-breaking spaces in Finlex titles can miss matches and suggests `collection: "as_enacted"` or one distinctive word.
- Rows carry `number`, `uri`, `page_url`, `is_in_force`, `latest_served_version`, `keywords`, optional `modified` (Finlex's last record change timestamp, not enactment date), optional `matched_title` (the former title that matched when a renamed consolidated act is re-fetched at `@latest` so `title` and other fields reflect the current expression), and optional `has_text` (`false` for a confirmed title-only record; omitted when a search page returned only a PDF manifestation)

---

### `filaw_search_decisions` <sub>tool</sub>

- `court` is required. KKO and KHO default to `precedent` and also publish `other_decision`. KHO also publishes `summary_archive`. TT and MAO each publish a single collection, `decision`. Unavailable combinations return `unsupported_decision_type`. Use an exact `keyword` (write `å, ä, ö` as published) or `diary_number` (for example, `S2022/77`) and the shared search filters.
- An empty first page is retried once with the keyword's first letter capitalized, and a notice says when that matched
- Rows carry `number`, `uri`, `page_url`, `keywords`, optional `modified` (Finlex's last record change timestamp, not decision date), and available `ecli`, `date`, `diary_number`, and `first_paragraph`. Pass the exact `uri` to `filaw_get_decision`.

---

### `filaw_search_government_proposals` <sub>tool</sub>

- `title` (case-insensitive Finnish or Swedish substring, such as `työsopimuslain`; write `å, ä, ö` as published) plus the shared search filters. An empty first page retries once with repeated or non-standard title whitespace collapsed to single spaces, and the last page of a multi-word title search emits a notice warning that extra spaces or embedded line breaks in Finlex titles can miss matches.
- Rows carry the HE `number`, `uri`, `page_url`, `ministry`, `affected_statutes`, optional `modified` (Finlex's last record change timestamp, not issue date), and `text_availability` (`xml`, `pdf_only`, or `unknown` when a search page ends on a PDF manifestation without fetching each expression)

---

### `filaw_lookup_citation` <sub>tool</sub>

- Accepts statute numbers (`55/2001`, dated `26.1.2001/55`, `L 55/2001`, or `SK 55/2001` / `SK 13.6.2024/318` for the Statute Book), `Title (N/YYYY)` citations, unparenthesized `Title N/YYYY` citations (verified against the resolved statute title), exact Finnish or Swedish titles (including Finnish genitives ending in `-lain`, `-kaaren`, or `-asetuksen`, Swedish definite/genitive titles, `VNA ` / `ang.`, `…L` suffixes, and trailing `(...)` fallback), curated abbreviations (`TSL`, `RL`, `OK`, `PL`, `HL`, `OYL`, and Swedish `ArbetsavtalsL`, `SL`, `RB`, `GL`, `ABL`), 21 recognized short names (`VahL`, `KSL`, `Hankintalaki`, etc. — see `filaw_list_reference` `short_names`), optional provisions (`TSL 7:3`, `TSL 7:2 §`, `7 luku 3 §:n 2 mom.`, shared markers such as `27 § 1 ja 2 momentti`, `sekä`/`samt`), `HE 157/2000` / `HE 158/2025 vp`, published KKO, KHO, TT, and MAO decision numbers, and numeric KKO/KHO ECLIs. Rejects treaty (`SopS`/`FördrS`) and EU instrument prefixes. Processes the first 25 `citations`. Set `language` to `fin` (default) or `swe`.
- One result per citation, in input order, with `status` `found` (including `page_url` and optional `notice` for renamed statute titles, skipped amending-act parentheticals in provision addresses, Statute Book fallback limits, or decision number/date mismatches), `ambiguous` (with `candidates`), or `not_found` (with the failing `stage`, `parse` or `lookup`, and `guidance`—including address-format parse guidance and cross-collection hints when a missed statute number exists in the other Finlex collection). KHO/HFD archive dates are checked against the Gregorian calendar at `parse`.
- A found statute citation can carry several addresses in one `provision_input`, ready to pass to `filaw_get_provision`. In `TSL 7 luku 3 §, 4 §`, both sections belong to chapter 7. Parenthesized amending-act references inside a provision address are skipped with a notice. Constitution citations accept `PL`, `GL`, `Perustuslaki`, `Suomen perustuslaki`, `Finlands grundlag`, `Grundlagen`, and `Grundlagens`. Swedish court and proposal citations include `HD:2024:12`, `HFD:2024:100`, and `RP 158/2025 rd`.
- Exact-title resolution checks up to 30 Finlex substring matches (with a Statute Book fallback for multi-word consolidated titles whose Finlex XML contains line breaks or non-breaking spaces). If the title exceeds that limit, use a statute number or narrow the search with `filaw_search_statutes`.

---

### `filaw_get_statute` <sub>tool</sub>

- `statute` takes a number (including dated `D.M.YYYY/N`), exact title, curated abbreviation, or recognized short name; `collection` is `consolidated` (default) or `as_enacted`; a consolidated read takes `asof` (default: today in Europe/Helsinki, omitted on `outline: "chapters"`) or an exact eight-digit `version`, not both
- Omit `part` for metadata and an outline. Consolidated chaptered statutes with more than 300 logical sections automatically return `outline: "chapters"` with a section-count notice when `outline`, `part`, `asof`, `version`, and `include_evidence` are omitted (pass `outline: "sections"` explicitly to date every section). Otherwise `outline` defaults to `"sections"`, listing and dating every section and annex (`as_enacted` outlines also include `enacting_clause` when present); set `include_evidence: true` for per-section evidence. Pass `outline: "chapters"` on any statute for fast chapter, chapterless-part, and `body` summaries (`path`, `section_count`, `first_section`, `last_section`) plus annex summaries without fetching older versions or decree titles.
- Pass `part` to read one chapter (`7 luku`, `7 kap.`), a structural path from the outline (`part_3__chp_1`, `chp_7`, `part_4`, `body`), an annex (`liite N` / `bilaga N` matched by printed annex number with positional fallback when unnumbered, bare `liite`/`bilaga` when sole annex, or strictly positional `attachment_N`; `part_not_found` lists `selector (label)`), or `entry_into_force` for the original commencement blocks (optionally filtered via `commencement_labels`, with unmatched labels listed in `missing_commencement_labels` and `notices`).
- Read each chapter's section rows for section wording, Finlex `editorial_notes` (separate from statutory text), and evidence. The chapter row carries material specific to the chapter, including unassigned chapter-level editorial remarks. Annex reads separate `prior_wording`, `editorial_notes`, and resolved `media_links` (such as PDF-only annexes) and report dated wording or repeal status. When acts share a title, candidates include available dates, `page_url`, and in-force flags. An explicit `asof` can resolve the title when the dates establish a single match. Renamed acts include a former-title notice; when the per-call enacting-clause conflict check limit is reached, affected paths report `conflict_not_checked` with a notice.
- Metadata includes `page_url` (for consolidated statutes, the `www.finlex.fi` page shows the latest consolidation and can differ from dated or exact-version wording), decrees issued under the act, preparatory works, corrigenda, translations (with optional `translation_type`, and `url` included only when Finlex serves a PDF file component rather than a title-only record), and the AKN download link. Chapter, part, annex, and commencement reads keep decree numbers and source links. `sections` outlines also look up decree titles within a shared time budget. `downloads.pdf` appears when Finlex serves a confirmed PDF for the selected expression. `downloads.pdf_notice` reports inconclusive availability.
- `status` is `found`, `not_found` (pointing to the other collection when a statute number exists there), `ambiguous`, `part_not_found`, or `title_only`

---

### `filaw_get_provision` <sub>tool</sub>

- Processes the first ten `provisions` from one statute, written (`7 luku 3 § 2 mom.`, `7 luku 3 §:n 2 mom.`, `21:1`, `21:1 §`, `3 a §`) or as `{ chapter, section, subsection, item }`. Statute, collection, and date selection work as in `filaw_get_statute` (including `page_url`, renamed-act notices, and cross-collection miss guidance). An unparseable address returns `invalid_provision_address` on its own row, with annex inputs directed to `filaw_get_statute` `part`.
- A subsection's number is its printed number, its `eId` number, or its position when no omission (`– – –`) comes before it. An amending act prints a changed subsection after an omission without a number, so it has no `(n)` label, a numeric subsection address returns `not_found` with guidance to read the whole section, and an item inside it is addressed without a subsection.
- For a dated `found` row, read `in_force_wording`. A differing source text appears in `snapshot_wording`. For `not_yet_in_force`, the adopted wording commences after the requested date. Check `predecessor` to learn whether earlier wording was established, absent, or unresolved. An established predecessor supplies `in_force_wording`. Other outcomes include `repealed` (including `<paragraph>` item repeal placeholders), `not_found`, `ambiguous`, and `unresolved`. An unresolved provision carries any `proven_wording` and a typed `reason` per path (including `conflict_not_checked`, with a notice guiding a repeat call or single-section read). Non-absent rows also carry Finlex `editorial_notes` attached to the enclosing section when present.
- `evidence` names the controlling act and its recorded commencement and end dates for each contributing path (omitting `effective_from` on settled unmapped staggered rows while keeping `commencement_label`). Read `evidence[].commencement_label` in the top-level `commencement_blocks` table when present. Exact reads can return distinct wordings at the same address in `snapshot_variants` (omitting `label` for an unversioned original-act branch); dated reads use commencement evidence and report any pending alternatives.

---

### `filaw_list_amendments` <sub>tool</sub>

- A consolidated statute's amending acts, newest first; filter by commencement date (`effective_from`, `effective_to`, matching both recorded act dates and calendar start dates stated in the commencement block) or `status` (`adopted`, `in_force`, `expired`, `unknown`), judged as of today in Europe/Helsinki and echoed in `asof`. Date-filtered calls report `undated_rows` for acts excluded for having neither a recorded nor a stated start date.
- `limit` defaults to 25 and is clamped to 100; continue with `next_offset` as `offset`; `total` counts the matching acts
- Response and rows carry `page_url`, and response `notices` forwards statute selection notices (such as renamed titles); rows also carry recorded commencement (`effective_from`), optional `other_starts` (additional calendar start dates stated in the commencement block), and end dates, Finlex's editorial note, published commencement and transitional text, the served consolidation label, and preparatory-work references (HE, committee report, parliamentary response)
- Set `provision` to a section such as `7:3` to find acts whose Finnish or Swedish editorial note identifies that section. A matched row can include its `change`. Check `unscoped_rows` for acts whose notes leave a possible match unresolved. The count applies across the filtered result, including empty pages.
- A note that names a section without its chapter (`muutt. 58 §:ää`) counts for the chapter that holds that section number in the current text. When the number appears in more than one chapter, the row stays in `unscoped_rows`.

---

### `filaw_get_decision` <sub>tool</sub>

- Processes the first ten `decisions`, as exact Finlex URIs returned by search, published citations such as `KHO:1985-A-II-80`, `KHO 7.4.2021/H1157`, `KKO 16/2024`, `TT 2025:1`, `MAO:1/2025`, `MAO:H244/2021`, and `MAO:19/21`, numeric KKO/KHO ECLIs, or `{ court, type, year, number }` (including historical series such as `A-II-80` and letter-prefixed numbers such as `H244`). A URI selects its expression language. Other selectors use `language` (`fin` or `swe`).
- Omit `outline`, `sections`, and `parts` (at most one per call) for the whole published body. Set `outline: true` for `headings` (`selector`, `heading`, `level`, `section`, `characters`) and `section_sizes` without body text; pick `sections` from `introduction`, `background`, `arguments`, `motivation`, and `decision` (absent blocks appear in `missing_sections`); or pass `parts` (heading selectors such as `heading-1` or exact headings, single decision only) to read specific headings (`sections[].selector`/`heading`, `missing_parts`, and `part_candidates` for repeated headings).
- A cited provision with a known statute (including `>= 1920` printed statute numbers and `<br/>`-split headnote paragraphs, excluding non-act and decision/proposal references), complete addresses, and decision date can include a ready-to-call `provision_input`. Its `asof` is the decision date. A citation pointing to an act from a later year retains its source reference without a dated selector. Check which law the court applied to the underlying events.
- Results carry `page_url`, the headnote, `cited_provisions` with Finlex links where resolvable, and a `notice` when a pre-1980 KKO record has only a heading or short summary, when a decision publishes only the headnote or no body text in the requested language (with a check of whether the counterpart `fin`/`swe` language has decision text), or when Finlex's published citation number or KHO/HFD archive date differs from the written citation. KHO/HFD archive dates are validated against the Gregorian calendar at `parse`. A `not_found` row gives `stage` (`parse` or `lookup`) and `guidance`, with `unsupported_decision_type` where applicable.

---

### `filaw_get_government_proposal` <sub>tool</sub>

- `proposal` as `HE 157/2000`, `HE 158/2025 vp`, `RP 157/2000 rd`, or `157/2000`, in `fin` or `swe`. Omit `part` and `provision` for the heading outline, pass a heading `selector` or exact unique heading in `part`, or pass a section address in `provision` (such as `12 §`, `11 b §`, `7:2`, or `7 luku 2 §`, optionally scoped by `part`) to extract that section's rationale outside the draft bill text. Found results include `page_url`; both outline rows and ambiguous candidates carry published `num` when present, one-based `level` within the outline group, and `characters` (containing part size for outline rows and ambiguous heading candidates, or matched rationale blocks' size for ambiguous provision candidates, which also carry `chapter` and matched `provision`).
- Use `max_level` to limit outline depth, or `parent` with a heading selector to see its descendants (incompatible with `part` or `provision`). The filters combine and keep the original selectors. For an empty XML body the detail tool checks whether Finlex serves a separate PDF.
- `status` is `outline`, `part` (including `provision` when a section rationale matched), `ambiguous` (repeated heading or multiple matching section rationales, with `candidates`), `part_not_found`, `pdf_only` (with the Finlex PDF `url`), `text_unavailable`, or `not_found`; a number without a four-digit year fails as `invalid_proposal`, and an unparseable or subsection/item `provision` fails as `invalid_provision`

---

### `filaw_list_reference` <sub>tool</sub>

- Takes an empty object and makes no Finlex request
- Returns collections and court types, statute type filters, numbering and version-label rules, provision syntax, curated `abbreviations`, recognized `short_names`, ECLI forms, search and cursor rules, and coverage limits such as proposals from 1992, KKO full text from 1980 and the KHO summary archive from 1946

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

Finlex-specific:

- Keyless Finlex Open Data API: consolidated statutes, the Statute Book, KKO, KHO, TT, and MAO decisions, government proposals, and translation links, in Finnish and Swedish
- The Statute Book (`as_enacted`) holds the authentic enacted wording. Consolidations are informational and can include adopted amendments before they take effect, so dated reads rebuild in-force wording path by path from commencement evidence and return `unresolved` where that evidence runs out
- Search covers titles and metadata; Finlex Open Data has no full-text search. The three search tools share `language` (`fin` default or `swe`), `order` (`number` default oldest first, or `recently_changed` for newest Finlex record changes first), `start_year`, `end_year`, `issued_on` (`YYYY-MM-DD`), `published_since`, and `limit` (default 5, clamped to 10). Pages continue with `next_cursor`; Finlex reports no total
- One request queue per process: requests start at least one second apart with at most three in flight, a Finlex rate limit holds every caller behind a shared cooldown, and a call that cannot be queued fails as `RateLimited` with a `retryAfter` delay
- Responses are capped after decompression at 8 MiB per document and 16 MiB per search page. An oversized page is read one document at a time, and an oversized document fails as `finlex_response_too_large`. Parsed documents are cached for up to ten minutes

Agent-friendly output:

- Provenance on every result: the Finlex attribution and license, exact expression URIs, human-readable `www.finlex.fi` `page_url` links, and the adoption labels behind each statute read (`expression_version`, `latest_version`, `first_served_version`)
- Per-item outcomes: `filaw_lookup_citation`, `filaw_get_provision`, and `filaw_get_decision` preserve ordering and duplicates. Inputs beyond the applied cap appear in `deferred`, with a notice. Missing or unparseable selectors return their own result and guidance.
- Dated evidence: dated reads carry path-specific statuses and typed `unresolved` reasons. Chapter, annex, and provision reads include evidence connecting the wording to controlling acts and commencement blocks. Link-only changes preserve the visible wording, and an amendment with confirmed changes elsewhere does not create a conflict at the selected path.
- Readable legal Markdown: Akoma Ntoso tables render as GFM pipe tables (with captions and cell spans), `<sup>`/`<sub>` render inline, and `<authorialNote>` footnotes render with inline markers and flushed note bodies.
- Call-level errors provide stable reasons and recovery hints for incompatible selectors, invalid ranges or cursors, unexpected Finlex payloads, and oversized responses.
- Lossless text: `content[]` carries the same data as `structuredContent`, evidence and source links included

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http finland-law-mcp-server https://finland-law.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add finland-law-mcp-server -- npx -y @cyanheads/finland-law-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "finland-law-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/finland-law-mcp-server"]
    }
  }
}
```

Finlex needs no API key. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). | `<app-root>/logs` |
| `STORAGE_PROVIDER_TYPE` | Storage backend: `in-memory`, `filesystem`, `supabase`, `cloudflare-kv/r2/d1`. | `in-memory` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the common framework overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.4.4](https://bun.sh/) or higher (or Node.js v24+).

- **Clone and install**:

  ```sh
  git clone https://github.com/cyanheads/finland-law-mcp-server.git
  cd finland-law-mcp-server && bun install
  cp .env.example .env   # optional framework overrides
  ```

- **Build and run the production version**:

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests**:
  ```sh
  bun run devcheck  # Lints, formats, type-checks, and more
  bun run test      # Runs the test suite
  ```

### Docker

```sh
docker run --rm -p 3010:3010 ghcr.io/cyanheads/finland-law-mcp-server:latest
```

The image defaults to HTTP transport, stateless session mode, and logs to `/var/log/finland-law-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/finland-law-mcp-server:latest"]`. To build locally, `docker build -t finland-law-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`), shared statute schemas, and blank-tolerant input helpers. |
| `src/services/finlex` | Finlex service layer: paced transport, route validation, Akoma Ntoso XML parsing, citation grammar, search, and statute version history. |
| `tests/` | Fixture-backed integration tests. |
| `docs/` | Design notes, including effective-date reconstruction and Finlex source constraints, and the generated project tree. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for logging, `ctx.state` for storage
- Register new tools in the `createApp()` arrays in `src/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.

Source material from [Finlex Open Data](https://www.finlex.fi/fi/avoin-data), published by Finland's Ministry of Justice and Legal Register Centre under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). This server reformats the material.
