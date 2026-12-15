# Privacy Policy: Exception Room

Last updated: December 2026

Exception Room is an Atlassian Forge app for Jira. This page describes what data it accesses and where that data goes.

## What the app stores

The app stores the following in Atlassian Forge hosted storage (`storage:app`):

- Lot, plot and report data. This is demo data that ships with the app, plus anything a user types in. User-entered data includes crop, lot and plot identifiers, report categories, notes and the free-text name a person enters as the reporter.
- Incident records the app creates from those reports, such as status, timestamps and the linked Jira issue key.
- The Jira project chosen in the app's settings.

This data stays in Forge hosted storage, which Atlassian operates. The app does not copy it anywhere else.

## What the app does in Jira

With the `read:jira-work` and `write:jira-work` scopes, the app:

- Reads the list of Jira projects the signed-in user can access, so the user can pick one.
- Creates Jira issues in the user-selected project when an incident opens.
- Adds comments to, and transitions, the issues it created, for example when an incident escalates or is resolved.

The app does not read or change other Jira issues for any other purpose.

## What the app does not do

- It does not send data to any external third-party server. The app makes no network calls outside Atlassian's Forge platform and Jira.
- It does not sell, share or use data for advertising.
- It does not send email, SMS or other notifications to anyone. Escalation is a state change and a Jira comment.

## Your data

Data entered in the app lives in the Jira site where the app is installed. Uninstalling the app removes it from that site. Issues the app created in Jira are ordinary Jira issues and remain until a Jira admin deletes them.

Do not enter personal or sensitive information in free-text fields. The app is built for produce lot observations and does not need it.

## Contact

Questions about this policy: emekachukwuma31@gmail.com
