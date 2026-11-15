# Codegeist 2026: requirements and submission checklist

Source: the Codegeist 2026 overview and Official Rules at
https://codegeist2026.devpost.com. The rules are the authority; this is a
working summary.

## Key dates (Pacific Time)

| Milestone | Date |
| --- | --- |
| Registration and submission open | Tue Oct 27, 2026, 9:00 AM |
| **Submission deadline** | **Tue Dec 22, 2026, 12:00 PM** (Wed Dec 23, 4:00 AM Manila) |
| Judging | Jan 5 – Feb 3, 2027 |
| Winners announced | On or around Feb 15, 2027 |

## Technical requirement

Build a Forge app that integrates with at least one Atlassian product or
platform capability: Jira, Confluence, Jira Service Management, Bitbucket,
Teamwork Graph, or Rovo.

It must install in a judge's test environment through an installation link and
run consistently.

## Category

**Apps for Specialized Industries**: give experts in manufacturing (and other
fields) the context to do their best work.

## Bonus prizes in scope

| Prize | What qualifies | Qorren plan |
| --- | --- | --- |
| Best Agents | A Forge app with `rovo:agent`, `rovo:agentConnector`, or reusable `rovo:skill` / `rovo:action` modules other agents can call | Core: disruption investigation agent plus reusable actions |
| Best apps with Teamwork Graph | Connects data into the graph and/or consumes it through the Teamwork Graph API | Core: consume connected context. Stretch: a custom connector for manufacturing data |
| Best app with Atlassian MCP | A Forge app exposing tools through the `rovo:mcp` module | Optional stretch |
| Best Marketplace published app | Published to Marketplace or submitted for listing | Not planned yet |

## Submission checklist

- [ ] Installation link for judges, created via "Start sharing your app", with setup instructions
- [ ] Demo video under 5 minutes, public on YouTube, covering bonus prize features
- [ ] Category and bonus prizes named on the form, with any supporting material
- [ ] Explanation of how Qorren meets the Forge plus Atlassian product requirement
- [ ] Devpost submission form fully completed before the deadline

## Setup basics (from the official setup video)

1. Get a free Atlassian Cloud developer site at go.atlassian.com/cloud-dev. Use a
   separate dev site, not a production one.
2. Install Node.js, then the Forge CLI (go.atlassian.com/forge-101).
3. Create an Atlassian API token and run `forge login`.
4. Run `forge create` to scaffold, then `forge deploy` and `forge install`.
5. When asking questions on community.developer.atlassian.com, use the hackathon tag.
