# Changelog

## 0.2.2 (2026-12-18)

- Operation protocol is description-only; waits revised to measured values: mouse/keyboard 3–5 s, screen read 60 s.
- `/cua` documented as a human command (not for agent automation); agent automation prefers built-in `cua_run_code` `cua.*` commands.

## 0.2.1

- Added operation protocol description (built-in commands first; per-operation wait with one retry then abandon).

## 0.2.0

- Merged `dsh-cua-fastpath` (/cua human command) and `dsh-cua-metrics` (cua_metrics tool, /cua-metrics command, timing listeners) into one bundle `dsh-cua-assist`.
