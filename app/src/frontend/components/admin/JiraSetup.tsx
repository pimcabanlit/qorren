// The admin page's Jira project section (Phase 4, task 1). Two ways to give Qorren a project:
// - Create one: check first (Qorren reads Jira and lists what exists and what it would create), then
//   confirm. Nothing is written in Jira before the confirm.
// - Map an existing project: pick it, then pick which of its issue types plays each Qorren role.
// Running "Create" again on a project Qorren made finds everything and changes nothing.

import React, { useCallback, useEffect, useState } from 'react';
import { Button, DynamicTable, Heading, Inline, Label, LoadingButton, Lozenge, SectionMessage, Select, Spinner, Stack, Text, Textfield } from '@forge/react';
import { makeInvoke } from '@forge/bridge';
import { ISSUE_ROLE_LABELS, type IssueRoleKey, type JiraProjectList, type JiraSetupPreview, type JiraSetupStatus, type ProjectIssueTypes } from '../../../shared/integrations';
import type { AdminPageResolvers } from '../../../shared/setup';
import { selected, textValue, type Option } from '../disruptions/common';
import { tableHead } from '../table-head';

const invoke = makeInvoke<AdminPageResolvers>();
const ROLES = Object.keys(ISSUE_ROLE_LABELS) as IssueRoleKey[];

const fail = (what: string, error: unknown) => {
  console.error(`Could not ${what}`, error);
  return `Qorren could not ${what}. Reload the page and try again.`;
};

export const JiraSetup = () => {
  const [status, setStatus] = useState<JiraSetupStatus>();
  const [notice, setNotice] = useState<{ ok: boolean; text: string }>();
  const [editing, setEditing] = useState(false);
  const [key, setKey] = useState('QRN');
  const [name, setName] = useState('Qorren');
  const [preview, setPreview] = useState<JiraSetupPreview>();
  const [busy, setBusy] = useState<'check' | 'create' | 'map'>();
  const [projects, setProjects] = useState<JiraProjectList>();
  const [mapKey, setMapKey] = useState<string>();
  const [types, setTypes] = useState<ProjectIssueTypes | null>();
  const [mapping, setMapping] = useState<Partial<Record<IssueRoleKey, string>>>({});

  const load = useCallback(async () => {
    try {
      setStatus(await invoke('getJiraSetup'));
    } catch (error) {
      setNotice({ ok: false, text: fail('read the Jira project setup', error) });
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const check = async () => {
    setBusy('check');
    setNotice(undefined);
    try {
      setPreview(await invoke('previewJiraSetup', { projectKey: key, projectName: name }));
    } catch (error) {
      setNotice({ ok: false, text: fail('read Jira', error) });
    } finally {
      setBusy(undefined);
    }
  };

  const create = async () => {
    setBusy('create');
    try {
      const result = await invoke('runJiraSetup', { projectKey: key, projectName: name });
      setNotice({ ok: result.ok, text: result.message });
      if (result.ok) {
        setPreview(undefined);
        setEditing(false);
        await load();
      }
    } catch (error) {
      setNotice({ ok: false, text: fail('set up the Jira project', error) });
    } finally {
      setBusy(undefined);
    }
  };

  const openMapping = async () => {
    try {
      setProjects(await invoke('listJiraProjects'));
    } catch (error) {
      setNotice({ ok: false, text: fail('list the Jira projects', error) });
    }
  };

  const pickProject = async (projectKey: string | undefined) => {
    setMapKey(projectKey);
    setTypes(undefined);
    setMapping({});
    if (!projectKey) return;
    try {
      const t = await invoke('getProjectIssueTypes', { projectKey });
      setTypes(t);
      if (t) setMapping(Object.fromEntries(ROLES.map((r) => [r, t.suggested[r] ?? undefined])) as Partial<Record<IssueRoleKey, string>>);
    } catch (error) {
      setNotice({ ok: false, text: fail("read that project's issue types", error) });
    }
  };

  const saveMapping = async () => {
    if (!mapKey || ROLES.some((r) => !mapping[r])) {
      setNotice({ ok: false, text: 'Choose an issue type for every role.' });
      return;
    }
    setBusy('map');
    try {
      const result = await invoke('mapJiraProject', { projectKey: mapKey, issueTypes: mapping as Record<IssueRoleKey, string> });
      setNotice({ ok: result.ok, text: result.message });
      if (result.ok) {
        setEditing(false);
        setProjects(undefined);
        await load();
      }
    } catch (error) {
      setNotice({ ok: false, text: fail('save the mapping', error) });
    } finally {
      setBusy(undefined);
    }
  };

  if (!status) {
    return (
      <Stack space="space.100">
        <Heading as="h2" size="medium">
          Jira project
        </Heading>
        {notice ? <Text>{notice.text}</Text> : <Spinner label="Loading the Jira project setup" />}
      </Stack>
    );
  }

  const projectOptions: Option[] = (projects?.projects ?? []).map((p) => ({ value: p.key, label: `${p.name} (${p.key})` }));
  const typeOptions: Option[] = (types?.issueTypes ?? []).map((t) => ({ value: t.id, label: t.name }));
  const showForms = status.scopesGranted && (editing || !status.project);

  return (
    <Stack space="space.200">
      <Heading as="h2" size="medium">
        Jira project
      </Heading>
      <Text>Qorren creates a Jira issue for each disruption and each follow-up action a planner confirms. Choose the project they go in.</Text>
      {!status.scopesGranted ? (
        <SectionMessage appearance="warning" title="Waiting for permissions">
          <Text>This version of Qorren needs new Jira permissions. Accept them in Jira settings, Apps, Manage apps, then reload this page.</Text>
        </SectionMessage>
      ) : null}
      {status.project ? (
        <SectionMessage appearance="success" title={`Issues go to ${status.project.name} (${status.project.key})`}>
          <Text>{status.project.how === 'CREATED' ? 'Qorren created this project.' : 'This is an existing project, mapped to Qorren.'}</Text>
        </SectionMessage>
      ) : null}
      {status.project ? (
        <DynamicTable
          label="Issue types"
          head={tableHead([{ key: 'role', content: 'Used for' }, { key: 'type', content: 'Issue type' }])}
          rows={status.project.issueTypes.map((t) => ({ key: t.role, cells: [{ key: 'role', content: ISSUE_ROLE_LABELS[t.role] }, { key: 'type', content: t.name }] }))}
        />
      ) : null}
      {status.project && status.scopesGranted && !editing ? (
        <Inline>
          <Button onClick={() => setEditing(true)}>Change the project</Button>
        </Inline>
      ) : null}
      {notice ? (
        <SectionMessage appearance={notice.ok ? 'success' : 'warning'}>
          <Text>{notice.text}</Text>
        </SectionMessage>
      ) : null}

      {showForms ? (
        <Stack space="space.200">
          <Heading as="h3" size="small">
            Create a Qorren project
          </Heading>
          <Text>Qorren first checks what exists. Nothing is created until you confirm.</Text>
          <Inline space="space.200">
            <Stack space="space.050">
              <Label labelFor="qorren-project-key">Project key</Label>
              <Textfield id="qorren-project-key" value={key} onChange={(e) => { setKey(textValue(e).toUpperCase()); setPreview(undefined); }} />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="qorren-project-name">Project name</Label>
              <Textfield id="qorren-project-name" value={name} onChange={(e) => { setName(textValue(e)); setPreview(undefined); }} />
            </Stack>
          </Inline>
          <Inline>
            <LoadingButton isLoading={busy === 'check'} onClick={check}>
              Check what will be created
            </LoadingButton>
          </Inline>
          {preview && !preview.ok ? (
            <SectionMessage appearance="warning">
              <Text>{preview.message}</Text>
            </SectionMessage>
          ) : null}
          {preview && preview.ok ? (
            <Stack space="space.100">
              <DynamicTable
                label="What setup will do"
                head={tableHead([{ key: 'what', content: 'In Jira' }, { key: 'state', content: '' }])}
                rows={preview.steps.map((s) => ({
                  key: s.what,
                  cells: [
                    { key: 'what', content: s.what },
                    { key: 'state', content: s.exists ? <Lozenge appearance="success">Already there</Lozenge> : <Lozenge appearance="new">Will be created</Lozenge> },
                  ],
                }))}
              />
              <Inline space="space.100">
                <LoadingButton appearance="primary" isLoading={busy === 'create'} onClick={create}>
                  {preview.nothingToCreate ? `Use ${preview.projectKey}` : 'Confirm and create'}
                </LoadingButton>
                <Button appearance="subtle" onClick={() => setPreview(undefined)}>
                  Cancel
                </Button>
              </Inline>
            </Stack>
          ) : null}

          <Heading as="h3" size="small">
            Or use an existing project
          </Heading>
          {!projects ? (
            <Inline>
              <Button onClick={openMapping}>Choose an existing project</Button>
            </Inline>
          ) : (
            <Stack space="space.100">
              <Label labelFor="qorren-map-project">Project</Label>
              <Select inputId="qorren-map-project" options={projectOptions} value={selected(projectOptions, mapKey)} onChange={(o: Option | null) => void pickProject(o?.value)} />
              {projects.truncated ? <Text>Showing the first 50 projects.</Text> : null}
              {types === null ? <Text>Qorren could not read that project. Choose another.</Text> : null}
              {types
                ? ROLES.map((role) => (
                    <Stack key={role} space="space.050">
                      <Label labelFor={`qorren-map-${role}`}>{ISSUE_ROLE_LABELS[role]}</Label>
                      <Select
                        inputId={`qorren-map-${role}`}
                        options={typeOptions}
                        value={selected(typeOptions, mapping[role])}
                        onChange={(o: Option | null) => setMapping((m) => ({ ...m, [role]: o?.value }))}
                      />
                    </Stack>
                  ))
                : null}
              {types ? (
                <Inline>
                  <LoadingButton appearance="primary" isLoading={busy === 'map'} onClick={saveMapping}>
                    Use this project
                  </LoadingButton>
                </Inline>
              ) : null}
            </Stack>
          )}
        </Stack>
      ) : null}
    </Stack>
  );
};
