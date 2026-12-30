# Changelog

## 0.2.3

Set `"onlyMyRules": true` in `.reviewmap.json` and only your own list decides the rating. Hover over a file to see code
that moved in or out of it, with where it came from and how many lines changed on the way. Uses the Review Map 1.21 engine.

## 0.2.2

Watch a single function or class in `.reviewmap.json`, with a note on what to check. Watched code that moves to another
file is flagged there too. Fewer false alarms: documents that only mention something risky are no longer flagged, and
the latest launch check fixes. Uses the Review Map 1.20 engine.

## 0.2.1

Uses the Review Map 1.12 engine: fewer false alarms on database policies that a later migration drops, and the latest
launch check fixes.

## 0.2.0

Launch check: how sure each problem is, a quick fix to mark one as fine (saved in `.reviewmap.json`), and the new
checks for prices, coupons, roles, other people’s records, login codes, prompt injection and uploads, and the
Supabase, Next.js and Stripe pack. Uses the Review Map 1.8 engine.

## 0.1.0

First release: review order sidebar, flags on lines and in Problems, status bar level, "Did the AI cheat?",
scope check, PR description, split plan, review checklist, since last review, launch check and the Claude Code seatbelt.
Uses the Review Map 1.5 engine.
