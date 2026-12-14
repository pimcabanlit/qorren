# Qorren privacy policy

Last updated: December 14, 2026

Qorren is a Forge app for Jira and Confluence, built by Ephraim Cabanlit as an entry to Atlassian
Codegeist 2026. This page says what Qorren stores, what it reads and writes, and where its data lives.

## Where Qorren runs

Qorren runs on Atlassian's cloud, as a Forge app. Its code runs in Forge functions, and its data is kept in
the Forge storage of the site it is installed on (Forge SQL and Forge key-value storage), both hosted by
Atlassian. Qorren has no servers of its own and makes no calls outside Atlassian: its manifest declares no
external hosts. Nothing is sent to the developer.

## What Qorren stores

On each site, in that site's Forge storage:

- Plant data that a site admin loads: the sample plant, or CSV files of production orders, routings, machines,
  shifts, stock and purchase orders.
- Disruptions that people record, the recovery options Qorren computes, the decisions people approve or reject,
  and the follow-up actions they confirm.
- The steps the Qorren planner agent takes in Rovo, and the summaries it saves.
- Settings: the Jira project and Confluence space Qorren uses, and the Confluence pages linked as policies.
- Atlassian account IDs, to record who recorded a disruption, who approved a decision, who confirmed an action
  and who asked the agent. Qorren stores only the account ID. Names and avatars are read from Atlassian when
  shown and are not stored.

## What Qorren reads and writes in Jira and Confluence

Qorren calls Jira, Confluence and the Teamwork Graph as the signed-in user, so it only sees what that person can
see. It creates Jira work items and writes a Confluence decision record page only when a person confirms it in
Qorren. Results read from Jira, Confluence and the Teamwork Graph are shown and not stored, apart from the keys
and IDs of the work items and pages Qorren links to a disruption.

## Rovo

The Qorren planner agent runs in Rovo. Qorren's actions give it figures from the site's Qorren data. The
conversation itself is handled by Rovo, under Atlassian's terms for Rovo.

## What Qorren does not do

Qorren does not track people, use analytics or advertising, or share or sell data to anyone.

## Keeping and deleting data

Qorren's data stays in the site's Forge storage while Qorren is installed. When a site admin uninstalls Qorren,
the app's stored data is deleted under Atlassian's Forge data retention rules. Jira work items and Confluence
pages that Qorren created belong to the site and stay until someone deletes them.

## Contact

Questions about Qorren or this policy: open an issue at https://github.com/pimcabanlit/qorren/issues.
