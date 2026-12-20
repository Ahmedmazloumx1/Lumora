# Phase 3: Defect Management, Metrics and SQA Audit

| Deliverable | File |
|---|---|
| D3.1 Defect analysis and root cause audit report | [D3.1-defect-analysis-and-rca.md](D3.1-defect-analysis-and-rca.md) |
| D3.2 Process compliance audit log | [D3.2-process-compliance-audit.md](D3.2-process-compliance-audit.md) |
| D3.3 Final quality metrics report | [D3.3-quality-metrics-report.md](D3.3-quality-metrics-report.md) |
| Dated exports and dashboard screenshots | [exports/](exports/) |

Data cut-off: 11 December 2026.

## Exports

| File pattern | Contents |
|---|---|
| `sonar-*.png` | SonarQube Cloud dashboard, issues list and pull request analyses |
| `sonar-*.json`, `sonar-*.jsonl` | SonarQube Cloud measures, issues and PR analyses from the public API. Contributor names are left out of the PR export |
| `jira-quality-snapshot-*.json` | Test Case status, Done Story history and every Bug with severity and root cause, from JQL |
| `github-pr-audit-*.json` | Every pull request with its reviews and the check runs on its head commit |
| `acceptance-<branch>-<commit>-*.json` | Automated acceptance run (71 Test Cases) per revision |
| `a11y-audit-<revision>-<commit>.json` | Mobile and accessibility audit at 375, 768 and 1280 px |
| `errfb-<revision>-<commit>.json` | Error-feedback and mobile-menu keyboard check |

Scripts that produced the exports (run them against a disposable database only):

- `tests/acceptance.mjs` with `tests/acceptance-db.php`: the 71 automated acceptance cases.
- `tests/audit/a11y-audit.mjs <lumora-root> <out-dir>`: responsive, accessibility and keyboard audit (LMR-44, 60, 61).
- `tests/audit/errfb.mjs <lumora-root> <out.json>`: error feedback and mobile-menu focus check (LMR-178).

The audit scripts need `puppeteer-core` and Chrome. Set `CHROME_PATH` if Chrome is not at its default Windows
location, and `PUPPETEER_FROM` to a `package.json` whose project has `puppeteer-core` installed if this repository
does not. `PHP_BINARY` and `DB_PORT` work as in `tests/smoke.mjs`.

The Jira dashboard screenshot is added by the Jira admin (D3.3 section 5).
