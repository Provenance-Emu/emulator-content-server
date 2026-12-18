<script lang="ts">
  import type { ContentRoot, ContentRootSummary, Library, LibraryOverview, LibraryScope } from '@ecs/client';
  import { ContentError } from '@ecs/client';
  import { onMount, untrack } from 'svelte';
  import type { ServerContext } from './lib/application';
  import {
    automaticText,
    coverage,
    type FolderAction,
    folderActions,
    folderName,
    folderNames,
    folderStatus,
    overviewTotals,
    runningLookup,
    stoppedLookupId,
    unavailableText,
    reviewLookupId,
    matchesLookupId,
    checkedDate,
  } from './lib/library-overview';
  import { explain } from './lib/problems';
  import DiscConversion from './DiscConversion.svelte';
  import FolderOrganizationPolicy from './FolderOrganizationPolicy.svelte';
  import FolderWatchPolicy from './FolderWatchPolicy.svelte';
  import LibraryCleanup from './LibraryCleanup.svelte';
  import LibraryJobs from './LibraryJobs.svelte';
  import ActionMenu, { type MenuAction } from './components/ActionMenu.svelte';
  import Modal from './components/Modal.svelte';
  import { reviewRequest } from './lib/status-bar';

  let {
    context,
    libraries,
    onrejected,
    onchanged = () => {},
  }: {
    context: ServerContext;
    libraries: Library[];
    onrejected: (status: 401 | 403) => void;
    onchanged?: () => void;
  } = $props();

  let overview = $state<LibraryOverview | null>(null);
  let summaries = $state<ContentRootSummary[]>([]);
  let failure = $state<string | null>(null);
  let actionFailure = $state<string | null>(null);
  let busy = $state('');
  let started = $state(0);
  // The status bar's "to review" opens straight onto that run.
  let selectedJob = $state<string | undefined>($reviewRequest ?? undefined);
  // The run list may have moved to another run since, so each new request opens its run again.
  // The list clears the request once it shows that run; the one this page opened with is already shown.
  let handledRequest = untrack(() => $reviewRequest);
  $effect(() => {
    const requested = $reviewRequest;
    if (!requested) {
      handledRequest = null;
      return;
    }
    if (requested !== handledRequest) {
      handledRequest = requested;
      untrack(() => showJob(requested));
    }
  });
  let activityHeading = $state<HTMLHeadingElement>();
  let folderPolicy = $state<{ root: Pick<ContentRoot, 'id' | 'label' | 'libraryId'> } | null>(null);
  let cleanupLibrary = $state('');
  const cleanupScope = $derived<LibraryScope | null>(
    cleanupLibrary === 'unassigned'
      ? { unassigned: true }
      : libraries.some((library) => library.id === cleanupLibrary)
        ? { libraryId: cleanupLibrary }
        : null,
  );
  let live = false;
  let loading = false;
  let retryAt = 0;
  const totals = $derived(overviewTotals(overview?.folders ?? []));
  const names = $derived(folderNames((overview?.folders ?? []).map((folder) => folder.label)));
  const count = (value: number) => value.toLocaleString();
  const libraryName = (id: string | null) =>
    id ? (libraries.find((library) => library.id === id)?.name ?? 'Library') : 'Unassigned';

  async function load() {
    if (!live || loading || Date.now() < retryAt) return;
    loading = true;
    try {
      const [next, roots] = await Promise.all([
        context.client.libraryOverview(),
        context.client.rootSummaries(),
      ]);
      if (!live) return;
      overview = next;
      summaries = roots.items;
      failure = null;
    } catch (error) {
      if (!live) return;
      if (error instanceof ContentError && error.status === 429)
        retryAt = Date.now() + (error.retryAfterMs ?? 60_000);
      failure = explain(error);
      if (error instanceof ContentError && (error.status === 401 || error.status === 403)) {
        live = false;
        onrejected(error.status);
      }
    } finally {
      loading = false;
    }
  }
  onMount(() => {
    live = true;
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 15_000);
    return () => {
      live = false;
      clearInterval(timer);
      // A review request not shown before leaving belongs to this visit only.
      reviewRequest.set(null);
    };
  });
  async function run(kind: 'scan' | 'match', rootId: string) {
    if (busy) return;
    busy = `${kind}:${rootId}`;
    actionFailure = null;
    try {
      const { job } = await context.client.createLibraryJob(
        kind === 'scan'
          ? { kind, rootId }
          : { kind, rootId, options: { online: true, checksum: true, allowExactNames: true } },
      );
      failure = null;
      showJob(job.id);
      await load();
    } catch (error) {
      actionFailure = explain(error);
    } finally {
      busy = '';
    }
  }
  function moreAction(action: FolderAction, rootId: string, reviewJob: string | undefined, stopped: boolean): MenuAction {
    if (action === 'review')
      return stopped
        ? { label: 'Review stopped lookup', detail: 'See what happened and resume the remaining work.', onselect: () => { if (reviewJob) showJob(reviewJob); } }
        : { label: 'Review matches', detail: 'Confirm or reject the matches the lookup was unsure of.', onselect: () => { if (reviewJob) showJob(reviewJob); } };
    if (action === 'scan')
      return { label: 'Check files', detail: 'Find added, changed and removed games.', disabled: !!busy, onselect: () => void run('scan', rootId) };
    return { label: 'Look up details', detail: 'Fetch missing details and covers.', disabled: !!busy, onselect: () => void run('match', rootId) };
  }
  function showJob(id: string) {
    selectedJob = id;
    started++;
    activityHeading?.focus();
  }
</script>

{#if folderPolicy}
  <Modal title={`Folder settings: ${folderName(folderPolicy.root.label)}`} onclose={() => (folderPolicy = null)}>
    <div class="folder-settings">
      <section aria-labelledby="folder-watch-heading">
        <h3 id="folder-watch-heading">Watch for changes</h3>
        <FolderWatchPolicy client={context.client} root={folderPolicy.root} {onrejected} />
      </section>
      <section aria-labelledby="folder-disc-heading">
        <h3 id="folder-disc-heading">Disc compression (CHD)</h3>
        <DiscConversion client={context.client} rootId={folderPolicy.root.id} />
      </section>
      <section aria-labelledby="folder-organize-heading">
        <h3 id="folder-organize-heading">Automatic organization</h3>
        <FolderOrganizationPolicy client={context.client} root={folderPolicy.root} {onrejected} />
      </section>
    </div>
  </Modal>
{/if}

<h1>Scans &amp; details</h1>
<p class="dim">
  Checking files updates which games are in your library. Looking up details and covers uses local
  game information and online catalogs. Review the results and recover stopped work below.
</p>
{#if failure}<p role="alert" class="problem">{failure}</p>{/if}
{#if actionFailure}<p role="alert" class="problem">{actionFailure}</p>{/if}
{#if overview}
  <p class="scan-automatic" role="status">
    <span class="dot" class:up={overview.automaticMatching}></span>
    {overview.automaticMatching
      ? 'Automatic lookup is on. The server checks new and changed games first and retries older misses when the queue is idle.'
      : 'Automatic lookup is off on this server. You can still look up details and covers from this page.'}
  </p>
  <dl class="scan-totals" aria-label="Library totals">
    <div><dt>Games</dt><dd>{count(totals.games)}</dd></div>
    <div><dt>With details</dt><dd>{count(totals.withDetails)}</dd></div>
    <div><dt>With a cover</dt><dd>{count(totals.withCover)}</dd></div>
    {#if totals.unavailable}<div><dt>Offline</dt><dd>{count(totals.unavailable)}</dd></div>{/if}
  </dl>
  <section aria-labelledby="scan-folders-heading">
    <h2 id="scan-folders-heading">Folders</h2>
    {#if overview.folders.length}
      <div class="table-scroll">
        <table class="scan-folders">
          <thead>
            <tr><th>Folder</th><th>Status</th><th class="numeric">Games</th><th>Details</th><th>Covers</th><th><span class="visually-hidden">Actions</span></th></tr>
          </thead>
          <tbody>
            {#each overview.folders as folder, index (folder.rootId)}
              {@const root = { id: folder.rootId, label: folder.label, libraryId: folder.libraryId }}
              {@const summary = summaries.find((entry) => entry.root.id === root.id)}
              {@const status = folderStatus(overview.automaticMatching, folder, summary)}
              {@const running = runningLookup(overview.folders, folder.rootId)}
              {@const actions = folderActions(folder, summary)}
              {@const stopped = stoppedLookupId(folder) !== undefined}
              {@const reviewJob = reviewLookupId(folder)}
              {@const activityJob = typeof folder.automatic.jobId === 'string' && folder.automatic.jobId !== reviewJob ? folder.automatic.jobId : undefined}
              <tr>
                <td class="scan-folder" title={folder.label}>
                  <strong>{names[index] ?? folder.label}</strong>
                  <small class="dim">{libraryName(folder.libraryId)}</small>
                </td>
                <td class="scan-status">
                  <span class="status-pill {status.tone}">{status.label}</span>
                  <small class="dim">
                    {#if summary?.online === false}Folder offline.
                    {:else if summary?.scanState === 'failed'}File check stopped. Check files to retry.
                    {:else if summary?.lastScanAt && summary.scanState !== 'pending'}Files checked {checkedDate(summary.lastScanAt)}. {/if}{automaticText(overview.automaticMatching, folder, running && (names[overview.folders.indexOf(running)] ?? running.label))}
                  </small>
                  {#if folder.unavailable}
                    <small class="dim">{unavailableText(folder.unavailable, summary?.online)}</small>
                    <button type="button" class="small" disabled={!!busy} aria-label={`Check files again in ${folder.label}`} onclick={() => void run('scan', folder.rootId)}>Check again</button>
                  {/if}
                </td>
                <td class="numeric" data-label="Games">{count(folder.games)}</td>
                {#each [['Details', folder.withDetails], ['Covers', folder.withCover]] as [name, part] (name)}
                  {@const percent = coverage(Number(part), folder.games)}
                  <td data-label={String(name)}>
                    <div class="meter" title={`${count(Number(part))} of ${count(folder.games)} have ${String(name).toLowerCase()}`}>
                      <span>{percent}%</span>
                      <span class="meter-track" aria-hidden="true"><span class="meter-fill" style:width={`${percent}%`}></span></span>
                      <small class="dim">{count(Number(part))} of {count(folder.games)}</small>
                    </div>
                  </td>
                {/each}
                <td>
                  <div class="row-actions">
                    {#if actions.primary === 'review' && reviewJob}
                      <button type="button" class="small primary" aria-label={stopped ? `Review stopped lookup in ${folder.label}` : `Review lookup matches in ${folder.label}`} onclick={() => showJob(reviewJob)}>Review</button>
                    {:else if actions.primary === 'match'}
                      <button type="button" class="small" disabled={!!busy} aria-label={`Look up details and covers in ${folder.label}`} onclick={() => void run('match', folder.rootId)}>Look up details</button>
                    {:else}
                      <button type="button" class="small" disabled={!!busy} aria-label={`Check files in ${folder.label}`} onclick={() => void run('scan', folder.rootId)}>Check files</button>
                    {/if}
                    <ActionMenu
                      label={`More actions for ${folder.label}`}
                      actions={[
                        ...actions.more.map((action) => moreAction(action, folder.rootId, reviewJob, stopped)),
                        ...(activityJob
                          ? [activityJob === matchesLookupId(folder)
                              ? { label: 'Review newer matches', detail: 'Confirm or reject the matches the latest lookup was unsure of.', onselect: () => showJob(activityJob) }
                              : { label: 'View lookup activity', onselect: () => showJob(activityJob) }]
                          : []),
                        { label: 'Folder settings…', detail: 'Watch for changes, compress discs (CHD) and organize files.', onselect: () => (folderPolicy = { root }) },
                      ]}
                    />
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {:else}
      <p>Add a folder in Libraries to start checking for games.</p>
    {/if}
  </section>
{:else if !failure}
  <p class="dim" role="status">Loading library status…</p>
{/if}
<section aria-labelledby="scan-activity-heading">
  <h2 id="scan-activity-heading" tabindex="-1" bind:this={activityHeading}>Activity and review</h2>
  <h3>File checks and lookups</h3>
  {#key started}<LibraryJobs {context} scope={{}} {libraries} folders={overview?.folders ?? []} initialJobId={selectedJob} {onchanged} />{/key}
  <h3>Library cleanup</h3>
  <label class="matching-field">
    Cleanup library
    <select bind:value={cleanupLibrary}>
      <option value="">Choose a library</option>
      {#each libraries as library (library.id)}
        <option value={library.id}>{library.name}</option>
      {/each}
      <option value="unassigned">Unassigned folders</option>
    </select>
  </label>
  {#if cleanupScope}
    <LibraryCleanup {context} scope={cleanupScope} {onchanged} />
  {/if}
</section>
