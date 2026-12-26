# finland-law-mcp-server - Directory Structure

Generated on: 2026-12-26 07:42:25

```text
finland-law-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   ├── 0.3.x/
│   ├── 0.4.x/
│   ├── 0.5.x/
│   ├── 0.6.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── prune-musl-packages.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── finland-law-guide/
│       └── SKILL.md
├── src/
│   ├── mcp-server/
│   │   └── tools/
│   │       └── definitions/
│   │           ├── filaw-get-decision.tool.ts
│   │           ├── filaw-get-government-proposal.tool.ts
│   │           ├── filaw-get-provision.tool.ts
│   │           ├── filaw-get-statute.tool.ts
│   │           ├── filaw-list-amendments.tool.ts
│   │           ├── filaw-list-reference.tool.ts
│   │           ├── filaw-lookup-citation.tool.ts
│   │           ├── filaw-search-decisions.tool.ts
│   │           ├── filaw-search-government-proposals.tool.ts
│   │           ├── filaw-search-statutes.tool.ts
│   │           ├── input-helpers.ts
│   │           ├── read-batch.ts
│   │           └── statute-schemas.ts
│   ├── services/
│   │   └── finlex/
│   │       ├── citation-grammar.ts
│   │       ├── client.ts
│   │       ├── document-metadata.ts
│   │       ├── editorial-scope.ts
│   │       ├── enacted-chapter-scope.ts
│   │       ├── identity.ts
│   │       ├── request.ts
│   │       ├── routes.ts
│   │       ├── search.ts
│   │       ├── source-shape-error.ts
│   │       ├── statute-history.ts
│   │       ├── statute-metadata.ts
│   │       ├── statutes.ts
│   │       ├── vocabulary.ts
│   │       └── xml.ts
│   └── index.ts
├── tests/
│   ├── integration/
│   │   ├── document-fixtures.ts
│   │   ├── finlex-amendment-dates.int.test.ts
│   │   ├── finlex-catalog-cache.int.test.ts
│   │   ├── finlex-citation.int.test.ts
│   │   ├── finlex-clock.ts
│   │   ├── finlex-commencement.int.test.ts
│   │   ├── finlex-discovery.int.test.ts
│   │   ├── finlex-document-reads.int.test.ts
│   │   ├── finlex-enacted-scope.int.test.ts
│   │   ├── finlex-recovery.int.test.ts
│   │   ├── finlex-search.int.test.ts
│   │   ├── finlex-statutes.int.test.ts
│   │   ├── finlex-temporal-evidence.int.test.ts
│   │   ├── finlex-title-resolution.int.test.ts
│   │   ├── finlex-transport.int.test.ts
│   │   └── scan-timing.ts
│   └── tools/
│       └── blank-language.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
