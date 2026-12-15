import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button, ButtonGroup, DynamicTable, EmptyState, Form, FormFooter, FormSection, Heading, HelperMessage,
  Inline, Label, Lozenge, RequiredAsterisk, SectionMessage, SectionMessageAction, Select, Stack, Strong,
  Tab, TabList, TabPanel, Tabs, Text, Textfield, useForm,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { CHECKLIST_LABEL, CHECKLIST_TITLE } from '../domain/steps.js';
import { pluralize } from '../domain/text.js';

// ---------- Wording (one place, so the page reads the same everywhere) ----------

const TAGLINE =
  'Helps teams act in time on corroborated warnings about produce lots: it stays quiet until reports from different people agree, then opens an incident and says why.';

const DEMO_NOTE =
  'Demo data is synthetic: made-up lots, people and reports. Nothing real is read or sent anywhere.';

// What to tell the person after an action worked.
const DONE = {
  loadDemo: 'Demo data loaded. Alerts are at the top; quiet lots explain why they are quiet.',
  resetDemo: 'Demo data cleared.',
  addReport: 'Report added. If it tips a lot over, the lot moves up to "Needs attention".',
  addFieldReport: 'Field report added. Check the plots table to see whether the plot is now flagged.',
  acknowledge: 'Incident acknowledged. It will not be escalated.',
  resolve: 'Incident resolved.',
};

// Same list as CATEGORIES in src/domain/apply.js. The backend re-checks it, so this is only for the dropdown.
const CATEGORY_OPTIONS = [
  { label: 'Heat (bags or crates feel warm)', value: 'heat' },
  { label: 'Delay (late truck or handover)', value: 'delay' },
  { label: 'Rejection (buyer rejected produce)', value: 'rejection' },
  { label: 'Moisture (wet or damp produce)', value: 'moisture' },
  { label: 'Damage (crushed or bruised produce)', value: 'damage' },
];

// The shape Select hands back through useForm is unverified: accept a plain value or { label, value }.
const pick = (v) => (v && typeof v === 'object' ? v.value : v);

let actionInFlight = false;   // true while a button or form action is running (see run())

const errorText = (e) => (e && e.message) || String(e);
const cropLabel = (crop) => String(crop || '').replace(/_/g, ' ');

function timeLeft(hours) {
  if (hours === null || hours === undefined) return 'Shelf life (est.) unknown';
  if (hours <= 0) return 'Shelf life (est.) ended';
  return `est. ${hours} h of shelf life left`;
}

// Jira lines for one lot: the issue key as text, or what is happening instead.
const PENDING_NOTES = ['Waiting to sync with Jira', 'Creating in Jira...'];
function jiraLines(r, configured) {
  if (r.issueKey) return [`Jira issue ${r.issueKey}`, ...(r.issueNote ? [`Jira problem: ${r.issueNote}`] : [])];
  if (!configured) return [];
  if (!r.issueNote || PENDING_NOTES.includes(r.issueNote)) return [`Jira issue: ${r.issueNote || 'waiting to be created'}`];
  return ['Jira issue: not created yet', `Jira problem: ${r.issueNote}`];
}

const QUIET_COLUMNS = [
  { key: 'lot', label: 'Lot', width: 8 },
  { key: 'status', label: 'Status', width: 10 },
  { key: 'crop', label: 'Crop', width: 12 },
  { key: 'qty', label: 'Quantity (kg)', width: 10 },
  { key: 'left', label: 'Shelf life (est.)', width: 15 },
  { key: 'because', label: 'Quiet because', width: 45 },
];
const quietHead = { cells: QUIET_COLUMNS.map((c) => ({ key: c.key, content: c.label, width: c.width })) };

const PLOT_COLUMNS = ['Plot', 'Lots', 'Status', 'Evidence', 'What it means'];
const plotHead = { cells: PLOT_COLUMNS.map((c) => ({ key: c, content: c })) };

const App = () => {
  const [data, setData] = useState(null);           // view model from getDashboard
  const [loadError, setLoadError] = useState(null); // last getDashboard failure
  const [notice, setNotice] = useState(null);       // { kind, title?, text, area } after an action
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState('dashboard');    // 'dashboard' | 'setup'
  const [setup, setSetup] = useState(null);         // { config, projects, projectsError } from getSetup
  const [chosen, setChosen] = useState(null);       // project key picked on the setup screen
  const [setupMsg, setSetupMsg] = useState(null);   // { kind, text } result of Verify / Save
  const { handleSubmit, register, getFieldId } = useForm();
  const fieldForm = useForm();                      // the separate "field problem" form

  const refresh = async () => {
    try {
      setData(await invoke('getDashboard'));
      setLoadError(null);
    } catch (e) {
      setLoadError(errorText(e));
    }
  };

  useEffect(() => {
    refresh();
  }, []);

  // Calls a backend function, then shows what happened. Messages about the two report forms appear
  // next to the forms; everything else appears at the top.
  const run = async (fn, payload) => {
    // `busy` is React state, which updates after the click handler returns, so a fast double-click can
    // slip past it. The module-level flag below changes immediately and closes that gap.
    if (busy || actionInFlight) return;
    actionInFlight = true;
    const area = fn === 'addReport' || fn === 'addFieldReport' ? 'forms' : 'top';
    setBusy(true);
    setNotice(null);
    try {
      const res = await invoke(fn, payload);
      if (res && res.error) setNotice({ kind: 'warning', title: 'That did not work', text: res.error, area });
      else setNotice({ kind: 'success', text: DONE[fn] || 'Done.', area });
      await refresh();
    } catch (e) {
      setNotice({ kind: 'error', title: 'Something went wrong', text: errorText(e), area });
    } finally {
      actionInFlight = false;
      setBusy(false);
    }
  };

  const submitReport = (values) =>
    run('addReport', {
      lotId: pick(values.lot),
      category: pick(values.category),
      reporter: values.reporter,
    });

  const submitFieldReport = (values) =>
    run('addFieldReport', {
      plotId: pick(values.plot),
      category: pick(values.fieldCategory),
      reporter: values.fieldReporter,
      daysAgo: pick(values.seen),
    });

  const showNotice = (area) =>
    notice && notice.area === area ? (
      <SectionMessage appearance={notice.kind} title={notice.title}>
        <Text>{notice.text}</Text>
      </SectionMessage>
    ) : null;

  // ---------- Jira setup screen ----------

  const openSetup = async () => {
    setView('setup');
    setSetup(null);
    setSetupMsg(null);
    try {
      const s = await invoke('getSetup');
      setSetup(s);
      // Preselect the saved project, otherwise the first project returned.
      setChosen((s.config && s.config.projectKey) || (s.projects[0] && s.projects[0].key) || null);
    } catch (e) {
      setSetup({ config: null, projects: [], projectsError: errorText(e) });
    }
  };

  const verifyJira = async () => {
    setBusy(true);
    setSetupMsg(null);
    try {
      const res = await invoke('verifyJira', { projectKey: chosen });
      setSetupMsg({ kind: res.ok ? 'success' : 'error', text: res.message });
    } catch (e) {
      setSetupMsg({ kind: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  const saveSetup = async () => {
    setBusy(true);
    setSetupMsg(null);
    try {
      const res = await invoke('saveSetup', { projectKey: chosen });
      if (res.error) {
        setSetupMsg({ kind: 'error', text: res.error });
      } else {
        setSetupMsg({
          kind: 'success',
          text: `Saved. New incidents will become ${res.config.issueTypeName} issues in project ${res.config.projectKey}.`,
        });
        setSetup((prev) => ({ ...prev, config: res.config }));
      }
    } catch (e) {
      setSetupMsg({ kind: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  const clearSetup = async () => {
    setBusy(true);
    try {
      await invoke('clearSetup');
      setSetup((prev) => ({ ...prev, config: null }));
      setSetupMsg({ kind: 'success', text: 'Jira issues are switched off. Incidents still show on the dashboard.' });
    } catch (e) {
      setSetupMsg({ kind: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  const backToDashboard = async () => {
    setView('dashboard');
    await refresh();   // creates issues for incidents already open, if setup was just saved
  };

  if (view === 'setup') {
    const projects = (setup && setup.projects) || [];
    const options = projects.map((p) => ({ label: `${p.key} - ${p.name}`, value: p.key }));
    const selected = options.find((o) => o.value === chosen) || null;
    return (
      <Stack space="space.200">
        <Heading size="xlarge">Jira settings</Heading>
        <Text>
          Choose the Jira project where Exception Room opens one issue for every incident. Without this, the app
          still works and shows incidents on the dashboard only.
        </Text>
        {!setup ? <Text>Loading your Jira projects...</Text> : null}
        {setup && setup.projectsError ? (
          <SectionMessage appearance="error" title="Could not list your Jira projects">
            <Text>{setup.projectsError}</Text>
          </SectionMessage>
        ) : null}
        {setup && !setup.projectsError && projects.length === 0 ? (
          <SectionMessage appearance="warning" title="No Jira projects to choose from">
            <Text>No projects are visible to you. Create a project in Jira first, then come back to this page.</Text>
          </SectionMessage>
        ) : null}
        {projects.length > 0 ? (
          <Stack space="space.100">
            <Label labelFor="jira-project">Jira project</Label>
            <Select
              id="jira-project"
              options={options}
              value={selected}
              onChange={(option) => setChosen(pick(option))}
            />
            <HelperMessage>Selected project: {chosen || 'none'}</HelperMessage>
          </Stack>
        ) : null}
        {setup && setup.config ? (
          <Text>
            Saved: project {setup.config.projectKey} ({setup.config.projectName}), issue type {setup.config.issueTypeName}.
          </Text>
        ) : (
          <Text>Jira issues are currently off.</Text>
        )}
        {setupMsg ? (
          <SectionMessage appearance={setupMsg.kind === 'success' ? 'success' : 'error'}>
            <Text>{setupMsg.text}</Text>
          </SectionMessage>
        ) : null}
        <ButtonGroup label="Jira settings actions">
          <Button isDisabled={busy || !chosen} onClick={verifyJira}>Verify Jira access</Button>
          <Button appearance="primary" isDisabled={busy || !chosen} onClick={saveSetup}>Save Jira settings</Button>
          {setup && setup.config ? <Button isDisabled={busy} onClick={clearSetup}>Turn off Jira issues</Button> : null}
          <Button isDisabled={busy} onClick={backToDashboard}>Back to dashboard</Button>
        </ButtonGroup>
      </Stack>
    );
  }

  // ---------- Dashboard: loading and error states ----------

  if (loadError && !data) {
    return (
      <Stack space="space.200">
        <Heading size="xlarge">Exception Room</Heading>
        <SectionMessage appearance="error" title="The dashboard could not load">
          <Text>{loadError}</Text>
          <Text>This is usually temporary. Try again; if it keeps happening, check the app logs with "forge logs".</Text>
        </SectionMessage>
        <Button appearance="primary" onClick={refresh}>Try loading the dashboard again</Button>
      </Stack>
    );
  }
  if (!data) {
    return (
      <Stack space="space.200">
        <Heading size="xlarge">Exception Room</Heading>
        <Text>Loading the dashboard...</Text>
      </Stack>
    );
  }

  const jiraInfo = data.jira || { configured: false };
  const hasData = data.rows.length > 0;
  const staleWarning = loadError ? (
    <SectionMessage appearance="warning" title="Showing the last data that loaded">
      <Text>{`The latest refresh failed: ${loadError}`}</Text>
    </SectionMessage>
  ) : null;

  const jiraBanner = jiraInfo.configured ? null : (
    <SectionMessage
      appearance="information"
      title="Recommended: get a Jira issue for every incident"
      actions={[<SectionMessageAction key="setup" onClick={openSetup}>Open Jira settings</SectionMessageAction>]}
    >
      <Text>
        Right now incidents show on this dashboard only. In Jira settings, choose a project and the app creates one
        issue per incident and keeps it up to date.
      </Text>
    </SectionMessage>
  );

  // ---------- First screen: nothing loaded yet ----------

  if (!hasData) {
    return (
      <Stack space="space.200">
        <Heading size="xlarge">Exception Room</Heading>
        <Text>{TAGLINE}</Text>
        {showNotice('top')}
        {staleWarning}
        <EmptyState
          header="No produce lots to watch yet"
          headingLevel={2}
          description={`Load demo data to see it work: some lots raise alerts, others stay quiet and say why. ${DEMO_NOTE}`}
          primaryAction={
            <Button appearance="primary" isDisabled={busy} onClick={() => run('loadDemo')}>Load demo data</Button>
          }
        />
        {jiraBanner}
      </Stack>
    );
  }

  // ---------- Dashboard ----------

  const alerts = data.rows.filter((r) => r.alert);
  const quiet = data.rows.filter((r) => !r.alert);
  const lotOptions = data.rows.map((r) => ({ label: `${r.id} - ${cropLabel(r.crop)} (${r.location})`, value: r.id }));
  const plots = data.plots || [];
  const fieldOptions = data.fieldForm || { plots: [], categories: [], seen: [] };
  const flaggedPlots = plots.filter((p) => p.flagged).length;
  const hasL6 = data.rows.some((r) => r.id === 'L6');
  const hasL2 = data.rows.some((r) => r.id === 'L2');

  const quietRows = quiet.map((r) => ({
    key: r.id,
    cells: [
      { key: 'lot', content: <Strong>{r.id}</Strong> },
      { key: 'status', content: <Lozenge appearance="success" isBold>Quiet</Lozenge> },
      { key: 'crop', content: cropLabel(r.crop) },
      { key: 'qty', content: String(r.qtyKg) },
      { key: 'left', content: r.hoursLeft === null ? 'Unknown' : `${r.hoursLeft} h left` },
      { key: 'because', content: r.reason },
    ],
  }));

  const plotRows = plots.map((p) => ({
    key: p.plotId,
    cells: [
      { key: 'plot', content: <Strong>{p.plotId}</Strong> },
      { key: 'lots', content: p.lots.length ? p.lots.join(', ') : 'none yet' },
      {
        key: 'status',
        content: (
          <Lozenge appearance={p.flagged ? 'removed' : 'success'} isBold>
            {p.flagged ? 'Flagged' : 'Not flagged'}
          </Lozenge>
        ),
      },
      {
        key: 'evidence',
        content: p.flagged
          ? `${pluralize(p.count, `'${p.category}' report`)} from ${pluralize(p.observers, 'observer')}`
          : pluralize(p.fieldReports, 'field report'),
      },
      { key: 'note', content: p.note },
    ],
  }));

  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Heading size="xlarge">Exception Room</Heading>
        <Text>{TAGLINE}</Text>
      </Stack>

      {showNotice('top')}
      {staleWarning}
      {jiraBanner}

      <Inline space="space.200" alignBlock="center" shouldWrap>
        <Lozenge appearance={alerts.length ? 'removed' : 'success'} isBold>
          {alerts.length ? `${alerts.length} need attention` : 'Nothing needs attention'}
        </Lozenge>
        <Text><Strong>{data.atRiskKg} kg</Strong> under active incidents</Text>
        <Lozenge appearance="success" isBold>{`${quiet.length} quiet`}</Lozenge>
        {jiraInfo.configured ? <Text>{`Jira issues on: project ${jiraInfo.projectKey}`}</Text> : null}
      </Inline>
      <Text>{DEMO_NOTE}</Text>

      <Stack space="space.150">
        <Heading size="large">{alerts.length ? `Needs attention (${alerts.length})` : 'Needs attention'}</Heading>
        {alerts.length === 0 ? (
          <SectionMessage appearance="success" title="All clear">
            <Text>
              No lot has enough matching reports from different observers. The quiet lots below say why. Add a report
              further down to see a lot move up here.
            </Text>
          </SectionMessage>
        ) : (
          alerts.map((r) => {
            const actions = [];
            if (!r.acknowledged) {
              actions.push(
                <SectionMessageAction key="ack" onClick={() => run('acknowledge', { lotId: r.id })}>
                  {`Acknowledge ${r.id}`}
                </SectionMessageAction>
              );
            }
            actions.push(
              <SectionMessageAction key="resolve" onClick={() => run('resolve', { lotId: r.id })}>
                {`Resolve ${r.id}`}
              </SectionMessageAction>
            );
            return (
              <SectionMessage
                key={r.id}
                appearance={r.acknowledged ? 'warning' : 'error'}
                title={`${r.id} - ${cropLabel(r.crop)} - ${r.location}`}
                actions={actions}
              >
                <Stack space="space.100">
                  <Text>{r.reason}</Text>
                  <Inline space="space.200" shouldWrap>
                    <Text><Strong>{r.qtyKg} kg</Strong> in this lot</Text>
                    <Text><Strong>{timeLeft(r.hoursLeft)}</Strong></Text>
                  </Inline>
                  <Text>{r.note}</Text>
                  {r.steps && r.steps.length > 0 ? (
                    <Stack space="space.050">
                      <Text><Strong>{CHECKLIST_TITLE}</Strong></Text>
                      <Text>{CHECKLIST_LABEL}</Text>
                      {r.steps.map((step) => (
                        <Text key={step}>{`- ${step}`}</Text>
                      ))}
                    </Stack>
                  ) : null}
                  {jiraLines(r, jiraInfo.configured).map((line) => (
                    <Text key={line}>{line}</Text>
                  ))}
                </Stack>
              </SectionMessage>
            );
          })
        )}
      </Stack>

      <Stack space="space.150">
        <Heading size="large">{`Quiet lots (${quiet.length})`}</Heading>
        <Text>
          No action needed. A lot only raises an alert when enough reports about the same problem come from at least
          2 different observers within 24 hours, and fewer are needed as estimated shelf life runs short.
        </Text>
        <DynamicTable caption="Quiet lots and why each one is quiet" head={quietHead} rows={quietRows} emptyView="No quiet lots." />
      </Stack>

      {plots.length > 0 ? (
        <Stack space="space.150">
          <Heading size="large">Plots and field evidence</Heading>
          <Text>
            {`${pluralize(flaggedPlots, 'plot')} ${flaggedPlots === 1 ? 'is' : 'are'} flagged. A plot is flagged when 2 or more field reports of the same problem come from 2 different observers in the 7 days before a lot was harvested. Flagging lowers the bar by one report for that lot, but only for the storage problems paired with that field problem (the table says which). It raises vigilance only; it does not say what the problem is.`}
          </Text>
          <DynamicTable caption="Plots and whether their field reports are corroborated" head={plotHead} rows={plotRows} />
        </Stack>
      ) : null}

      <Stack space="space.150">
        <Heading size="large">Add a report</Heading>
        {hasL6 || hasL2 ? (
          <Text>
            Try it with the demo data:
            {hasL6 ? ' add a "Damage" report on L6 observed by Amina, and L6 moves up to Needs attention.' : ''}
            {hasL2 ? ' Add a "Delay" report on L2 observed by Amina: a second observer tips it over.' : ''}
          </Text>
        ) : null}
        {showNotice('forms')}
        <Tabs id="add-report-tabs">
          <TabList>
            <Tab>Storage or transport problem</Tab>
            <Tab>Field problem (before harvest)</Tab>
          </TabList>
          <TabPanel>
            <Form onSubmit={handleSubmit(submitReport)}>
              <FormSection>
                <Label labelFor={getFieldId('lot')}>Lot<RequiredAsterisk /></Label>
                <Select {...register('lot', { required: true })} options={lotOptions} />
                <Label labelFor={getFieldId('category')}>Problem<RequiredAsterisk /></Label>
                <Select {...register('category', { required: true })} options={CATEGORY_OPTIONS} />
                <Label labelFor={getFieldId('reporter')}>Observed by<RequiredAsterisk /></Label>
                <Textfield {...register('reporter', { required: true, maxLength: 40 })} />
                <HelperMessage>Type who saw it, up to 40 characters. Two different names count as two observers.</HelperMessage>
              </FormSection>
              <FormFooter>
                <Button appearance="primary" type="submit" isDisabled={busy}>Add storage or transport report</Button>
              </FormFooter>
            </Form>
          </TabPanel>
          <TabPanel>
            {fieldOptions.plots.length > 0 ? (
              <Form onSubmit={fieldForm.handleSubmit(submitFieldReport)}>
                <FormSection>
                  <Label labelFor={fieldForm.getFieldId('plot')}>Plot<RequiredAsterisk /></Label>
                  <Select {...fieldForm.register('plot', { required: true })} options={fieldOptions.plots} />
                  <Label labelFor={fieldForm.getFieldId('fieldCategory')}>Problem<RequiredAsterisk /></Label>
                  <Select {...fieldForm.register('fieldCategory', { required: true })} options={fieldOptions.categories} />
                  <Label labelFor={fieldForm.getFieldId('seen')}>When it was seen<RequiredAsterisk /></Label>
                  <Select {...fieldForm.register('seen', { required: true })} options={fieldOptions.seen} />
                  <HelperMessage>
                    A field report only counts for a lot if it was seen in the 7 days before that lot was harvested, so
                    choose a time earlier than the harvest shown next to the plot.
                  </HelperMessage>
                  <Label labelFor={fieldForm.getFieldId('fieldReporter')}>Observed by<RequiredAsterisk /></Label>
                  <Textfield {...fieldForm.register('fieldReporter', { required: true, maxLength: 40 })} />
                  <HelperMessage>
                    Two different names count as two observers. Field reports flag a problem; they never say what it is.
                  </HelperMessage>
                </FormSection>
                <FormFooter>
                  <Button appearance="primary" type="submit" isDisabled={busy}>Add field report</Button>
                </FormFooter>
              </Form>
            ) : (
              <Text>There are no plots yet. Load demo data to get plots with field history.</Text>
            )}
          </TabPanel>
        </Tabs>
      </Stack>

      <Stack space="space.100">
        <Heading size="large">Demo and Jira settings</Heading>
        <ButtonGroup label="Demo and Jira settings actions">
          <Button isDisabled={busy} onClick={() => run('loadDemo')}>Reload demo data</Button>
          <Button isDisabled={busy} onClick={() => run('resetDemo')}>Clear demo data</Button>
          <Button isDisabled={busy} onClick={openSetup}>Open Jira settings</Button>
        </ButtonGroup>
        <HelperMessage>
          Reloading replaces the current demo data with fresh lots. Clearing removes it. Your Jira project choice is kept.
        </HelperMessage>
      </Stack>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
