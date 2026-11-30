// The admin page's Confluence section (Phase 4, task 4). Confluence is optional: when the app isn't
// installed in Confluence on this site, the section says so in one line and offers nothing else. When
// it is: choose the Qorren space (decision records are written there), and link policy pages to the
// rows they document. The values stay in Qorren's tables; the link records which page and version
// they came from.

import React, { useCallback, useEffect, useState } from 'react';
import { Button, DynamicTable, Heading, Inline, Label, LoadingButton, SectionMessage, Select, Spinner, Stack, Text } from '@forge/react';
import { makeInvoke } from '@forge/bridge';
import type { ConfluencePageList, ConfluenceSetupStatus, ConfluenceSpaceList, PolicyKind, PolicyTargets } from '../../../shared/integrations';
import type { AdminPageResolvers } from '../../../shared/setup';
import { selected, type Option } from '../disruptions/common';
import { tableHead } from '../table-head';

const invoke = makeInvoke<AdminPageResolvers>();

const KIND_OPTIONS: Array<{ value: PolicyKind; label: string }> = [
  { value: 'SAFETY_STOCK', label: 'Safety stock policy' },
  { value: 'CHANGEOVER', label: 'Changeover matrix of a work center' },
  { value: 'BREAKDOWN', label: 'Breakdown procedure of a work center' },
];

const fail = (what: string, error: unknown) => {
  console.error(`Could not ${what}`, error);
  return `Qorren could not ${what}. Reload the page and try again.`;
};

export const ConfluenceSetup = () => {
  const [status, setStatus] = useState<ConfluenceSetupStatus>();
  const [notice, setNotice] = useState<{ ok: boolean; text: string }>();
  const [spaces, setSpaces] = useState<ConfluenceSpaceList>();
  const [spaceId, setSpaceId] = useState<string>();
  const [pages, setPages] = useState<ConfluencePageList>();
  const [targets, setTargets] = useState<PolicyTargets>();
  const [pageId, setPageId] = useState<string>();
  const [kind, setKind] = useState<PolicyKind>('SAFETY_STOCK');
  const [itemIds, setItemIds] = useState<string[]>([]);
  const [workCenterId, setWorkCenterId] = useState<string>();
  const [busy, setBusy] = useState<string>();

  const load = useCallback(async () => {
    try {
      setStatus(await invoke('getConfluenceSetup'));
    } catch (error) {
      setNotice({ ok: false, text: fail('read the Confluence setup', error) });
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (what: string, step: () => Promise<{ ok: boolean; message: string }>) => {
    setBusy(what);
    try {
      const result = await step();
      setNotice({ ok: result.ok, text: result.message });
      if (result.ok) await load();
      return result.ok;
    } catch (error) {
      setNotice({ ok: false, text: fail(what, error) });
      return false;
    } finally {
      setBusy(undefined);
    }
  };

  const heading = (
    <Heading as="h2" size="medium">
      Confluence (optional)
    </Heading>
  );
  if (!status) return <Stack space="space.100">{heading}{notice ? <Text>{notice.text}</Text> : <Spinner label="Loading the Confluence setup" />}</Stack>;
  if (!status.connected) {
    return (
      <Stack space="space.100">
        {heading}
        <Text>Confluence is not connected to this site. Qorren works without it; when Qorren is also installed in Confluence here, decision records and policy pages can be used.</Text>
      </Stack>
    );
  }
  if (!status.scopesGranted) {
    return (
      <Stack space="space.100">
        {heading}
        <SectionMessage appearance="warning" title="Waiting for permissions">
          <Text>This version of Qorren needs Confluence permissions. Accept them where you manage apps, then reload this page.</Text>
        </SectionMessage>
      </Stack>
    );
  }

  const spaceOptions: Option[] = (spaces?.spaces ?? []).map((s) => ({ value: s.id, label: `${s.name} (${s.key})` }));
  const pageOptions: Option[] = (pages?.pages ?? []).map((p) => ({ value: p.id, label: p.title }));
  const itemOptions: Option[] = (targets?.items ?? []).map((i) => ({ value: i.id, label: `${i.code} · ${i.name} (safety stock ${i.safetyStock})` }));
  // Changeover pages need a work center with changeover rules; a breakdown procedure fits any work center.
  const centerOptions: Option[] = (targets?.workCenters ?? [])
    .filter((w) => kind !== 'CHANGEOVER' || w.rules > 0)
    .map((w) => ({ value: w.id, label: kind === 'CHANGEOVER' ? `${w.code} · ${w.name} (${w.rules} rules)` : `${w.code} · ${w.name}` }));
  const forWorkCenter = kind === 'CHANGEOVER' || kind === 'BREAKDOWN';

  const openLinking = async () => {
    try {
      const [p, t] = await Promise.all([invoke('listConfluencePages'), invoke('getPolicyTargets')]);
      setPages(p);
      setTargets(t);
    } catch (error) {
      setNotice({ ok: false, text: fail('list the pages', error) });
    }
  };

  const link = async () => {
    if (!pageId) return setNotice({ ok: false, text: 'Choose a page.' });
    if (forWorkCenter && !workCenterId) return setNotice({ ok: false, text: 'Choose a work center.' });
    const ok = await run('link the page', () => invoke('linkPolicyPage', { pageId, kind, targetIds: forWorkCenter ? [workCenterId!] : itemIds }));
    if (ok) {
      setPageId(undefined);
      setItemIds([]);
      setWorkCenterId(undefined);
    }
  };

  return (
    <Stack space="space.200">
      {heading}
      <Heading as="h3" size="small">
        Qorren space
      </Heading>
      {status.space ? <Text>{`Decision records are written to ${status.space.name} (${status.space.key}).`}</Text> : <Text>Choose the space where Qorren writes decision records.</Text>}
      {!spaces ? (
        <Inline>
          <Button onClick={async () => { try { setSpaces(await invoke('listConfluenceSpaces')); } catch (error) { setNotice({ ok: false, text: fail('list the spaces', error) }); } }}>
            {status.space ? 'Change the space' : 'Choose a space'}
          </Button>
        </Inline>
      ) : (
        <Stack space="space.100">
          <Label labelFor="qorren-space">Space</Label>
          <Select inputId="qorren-space" options={spaceOptions} value={selected(spaceOptions, spaceId)} onChange={(o: Option | null) => setSpaceId(o?.value)} />
          <Inline>
            <LoadingButton
              appearance="primary"
              isLoading={busy === 'save the space'}
              isDisabled={!spaceId}
              onClick={async () => {
                if (spaceId && (await run('save the space', () => invoke('setConfluenceSpace', { spaceId })))) setSpaces(undefined);
              }}
            >
              Use this space
            </LoadingButton>
          </Inline>
        </Stack>
      )}

      {status.space ? (
        <Stack space="space.100">
          <Heading as="h3" size="small">
            Policy pages
          </Heading>
          <Text>Link a page in the Qorren space to the rows it documents. Decision records then cite the page and its version.</Text>
          {status.policies.length > 0 ? (
            <DynamicTable
              label="Linked policy pages"
              head={tableHead([{ key: 'page', content: 'Page' }, { key: 'rows', content: 'Documents' }, { key: 'version', content: 'Version' }, { key: 'remove', content: '' }])}
              rows={status.policies.map((p) => ({
                key: `${p.kind}-${p.pageId}-${p.target}`,
                cells: [
                  { key: 'page', content: p.title ?? `Page ${p.pageId}` },
                  { key: 'rows', content: p.target },
                  { key: 'version', content: p.version === null ? '' : String(p.version) },
                  {
                    key: 'remove',
                    content: (
                      <Button appearance="subtle" onClick={() => void run('remove the link', () => invoke('unlinkPolicyPage', { pageId: p.pageId, kind: p.kind }))}>
                        Remove link
                      </Button>
                    ),
                  },
                ],
              }))}
            />
          ) : (
            <Text>No policy page is linked yet.</Text>
          )}
          {!pages ? (
            <Inline>
              <Button onClick={openLinking}>Link a policy page</Button>
            </Inline>
          ) : (
            <Stack space="space.100">
              <Label labelFor="qorren-policy-page">Page</Label>
              <Select inputId="qorren-policy-page" options={pageOptions} value={selected(pageOptions, pageId)} onChange={(o: Option | null) => setPageId(o?.value)} />
              {pages.truncated ? <Text>Showing the first 100 pages of the space, by title.</Text> : null}
              <Label labelFor="qorren-policy-kind">It documents</Label>
              <Select
                inputId="qorren-policy-kind"
                options={KIND_OPTIONS}
                value={selected(KIND_OPTIONS, kind)}
                onChange={(o: Option | null) => {
                  setKind((o?.value as PolicyKind | undefined) ?? 'SAFETY_STOCK');
                  setWorkCenterId(undefined);
                }}
              />
              {kind === 'SAFETY_STOCK' ? (
                <Stack space="space.050">
                  <Label labelFor="qorren-policy-items">Items (leave empty for every item with a safety stock)</Label>
                  <Select
                    inputId="qorren-policy-items"
                    isMulti
                    options={itemOptions}
                    value={itemOptions.filter((o) => itemIds.includes(o.value))}
                    onChange={(o: Option[] | null) => setItemIds((o ?? []).map((x) => x.value))}
                  />
                </Stack>
              ) : (
                <Stack space="space.050">
                  <Label labelFor="qorren-policy-center">Work center</Label>
                  <Select inputId="qorren-policy-center" options={centerOptions} value={selected(centerOptions, workCenterId)} onChange={(o: Option | null) => setWorkCenterId(o?.value)} />
                </Stack>
              )}
              <Inline space="space.100">
                <LoadingButton appearance="primary" isLoading={busy === 'link the page'} onClick={link}>
                  Link page
                </LoadingButton>
                <Button appearance="subtle" onClick={() => setPages(undefined)}>
                  Cancel
                </Button>
              </Inline>
            </Stack>
          )}
        </Stack>
      ) : null}
      {notice ? (
        <SectionMessage appearance={notice.ok ? 'success' : 'warning'}>
          <Text>{notice.text}</Text>
        </SectionMessage>
      ) : null}
    </Stack>
  );
};
