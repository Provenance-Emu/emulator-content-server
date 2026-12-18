<script lang="ts">
  import type { Library, LibraryJob } from '@ecs/client';
  import { onMount, untrack } from 'svelte';
  import type { ServerContext } from '../lib/application';
  import { STALL_MS, createStatusBar, reviewRequest } from '../lib/status-bar';
  import Icon from './Icon.svelte';

  let {
    context,
    libraries,
    onrejected,
    onopenscans,
  }: {
    context: ServerContext;
    libraries: Library[];
    onrejected: (status: 401 | 403) => void;
    /** Opens Scans & details; the review request, if any, is already set. */
    onopenscans: () => void;
  } = $props();

  const bar = untrack(() => createStatusBar(context.client, { rejected: (status) => onrejected(status) }));
  let open = $state(false);
  const summary = $derived($bar.summary);
  const offline = $derived(summary?.volumes.filter((volume) => !volume.online) ?? []);
  const drives = $derived(summary?.volumes.length ?? 0);
  const first = $derived(summary?.running[0]);

  onMount(() => {
    bar.start();
    return () => {
      bar.stop();
      // The bar belongs to one server and session; a request it made doesn't carry over.
      reviewRequest.set(null);
    };
  });

  function scopeName(job: LibraryJob) {
    const { rootId, libraryId, unassigned } = job.scope;
    if (rootId) {
      for (const volume of summary?.volumes ?? []) {
        const folder = volume.folders.find((f) => f.root.id === rootId);
        if (folder) return folder.root.label;
      }
      return 'Saved folder';
    }
    if (libraryId) return libraries.find((library) => library.id === libraryId)?.name ?? 'Library';
    return unassigned ? 'Unassigned folders' : 'All libraries';
  }
  const kindText = (job: LibraryJob) => (job.kind === 'scan' ? 'Checking files' : 'Finding details and covers');
  /** A long folder check or lookup can go quiet and still be working, so it's only noted. */
  function quietText(job: LibraryJob) {
    const minutes = Math.round((Date.now() - Date.parse(job.updatedAt)) / 60_000);
    return `still working, no progress for ${Math.max(Math.round(STALL_MS / 60_000), minutes)} minutes`;
  }
  function review() {
    reviewRequest.set(summary?.reviewJobId ?? null);
    open = false;
    onopenscans();
  }
  function scans() {
    open = false;
    onopenscans();
  }
</script>

{#if !summary && $bar.failure}
  <section class="status-bar alert" aria-label="Server status">
    <p class="problem" role="alert">Server status isn't available. {$bar.failure}</p>
  </section>
{:else if summary}
  <section class="status-bar" class:alert={offline.length > 0} aria-label="Server status">
    {#each $bar.lost as key (key)}
      {@const name = summary.volumes.find((volume) => volume.key === key)?.name ?? key}
      <div class="status-bar-warning" role="alert">
        <span><strong>{name} went offline.</strong> Games on it can't be played or checked until it's connected again.</span>
        <button type="button" class="quiet" aria-label={`Dismiss the warning about ${name}`} onclick={() => bar.dismiss(key)}><Icon name="close" /></button>
      </div>
    {/each}
    <div class="status-bar-row">
      <button type="button" class="status-bar-toggle" aria-expanded={open} aria-controls="status-bar-detail" onclick={() => (open = !open)}>
        {#if first}
          <span class="status-pill active">{kindText(first)} · {first.processed.toLocaleString()} of {first.total.toLocaleString()}</span>
          {#if summary.running.length > 1}<span class="dim">+{summary.running.length - 1} more</span>{/if}
        {/if}
        {#if summary.stalled.length}
          <span class="status-pill attention">{summary.stalled.length} stopped</span>
        {/if}
        {#if $bar.failure || $bar.restartFailure}<span class="status-pill danger">Problem</span>{/if}
        {#if offline.length}
          <span class="status-pill danger">{offline.length === 1 ? `${offline[0]?.name} offline` : `${offline.length} drives offline`}</span>
        {:else if drives}
          <span class="status-pill positive">{drives === 1 ? 'Drive connected' : `All ${drives} drives connected`}</span>
        {/if}
        {#if !first && !summary.stalled.length && !summary.review}<span class="dim">Nothing running</span>{/if}
        <span class="status-bar-chevron" class:open aria-hidden="true"><Icon name="forward" /></span>
        <span class="visually-hidden">{open ? 'Hide' : 'Show'} details</span>
      </button>
      {#if summary.review}
        <button type="button" class="status-bar-review" onclick={review}>
          <strong>{summary.review.toLocaleString()}</strong> to review
        </button>
      {/if}
    </div>

    {#if open}
      <div id="status-bar-detail" class="status-bar-detail">
        {#if $bar.failure}<p class="problem" role="alert">{$bar.failure}</p>{/if}
        {#if $bar.restartFailure}<p class="problem" role="alert">{$bar.restartFailure}</p>{/if}
        <div class="status-bar-group">
          <h2>Running</h2>
          {#each summary.running as job (job.id)}
            <div class="status-bar-item">
              <span><strong>{scopeName(job)}</strong><span class="dim">{kindText(job)}{job.state === 'queued' ? ' · waiting' : ''}{summary.quiet.includes(job.id) ? ` · ${quietText(job)}` : ''}</span></span>
              <progress max={Math.max(1, job.total)} value={job.processed} aria-label={`${scopeName(job)} progress`}></progress>
              <span class="dim">{job.processed.toLocaleString()} of {job.total.toLocaleString()}</span>
            </div>
          {:else}
            <p class="dim">Nothing is running.</p>
          {/each}
        </div>
        {#if summary.stalled.length}
          <div class="status-bar-group">
            <h2>Stopped</h2>
            {#each summary.stalled as job (job.id)}
              <div class="status-bar-item">
                <span><strong>{scopeName(job)}</strong><span class="dim">{kindText(job)} · Paused · {job.processed.toLocaleString()} of {job.total.toLocaleString()} done</span></span>
                <button type="button" disabled={!!$bar.busy} onclick={() => void bar.resume(job)}>
                  {$bar.busy === job.id ? 'Restarting…' : 'Restart'}
                </button>
              </div>
            {/each}
          </div>
        {/if}
        <label class="status-bar-check">
          <input type="checkbox" checked={$bar.autoResume} onchange={(event) => bar.setAutoResume(event.currentTarget.checked)} />
          Restart paused runs on their own while this page is open
        </label>
        {#if $bar.resumed.length}<p class="dim">Restarted {$bar.resumed.length} paused {$bar.resumed.length === 1 ? 'run' : 'runs'} on its own.</p>{/if}
        <div class="status-bar-group">
          <h2>Drives</h2>
          {#each summary.volumes as volume (volume.key)}
            <div class="status-bar-item">
              <span><strong>{volume.name}</strong><span class="dim">{volume.folders.length} {volume.folders.length === 1 ? 'folder' : 'folders'}</span></span>
              <span class={`status-pill ${volume.online ? 'positive' : 'danger'}`}>{volume.online ? 'Connected' : 'Offline'}</span>
            </div>
          {:else}
            <p class="dim">No folders added yet.</p>
          {/each}
        </div>
        <div class="status-bar-footer">
          <button type="button" class="quiet" onclick={scans}>Open Scans &amp; details</button>
        </div>
      </div>
    {/if}
  </section>
{/if}

<style>
  .status-bar {
    position: sticky;
    top: 0;
    z-index: 20;
    display: grid;
    gap: var(--space-2);
    margin-bottom: var(--space-4);
    padding: var(--space-2) var(--space-3);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-panel);
    background: color-mix(in srgb, var(--color-surface) 88%, transparent);
    box-shadow: var(--shadow-panel);
    backdrop-filter: blur(12px);
  }
  .status-bar.alert { border-color: color-mix(in srgb, var(--color-danger) 45%, transparent); }
  .status-bar-row { display: flex; align-items: center; gap: var(--space-2); }
  .status-bar-toggle {
    display: flex;
    flex: 1 1 auto;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    min-height: var(--control-height-compact);
    padding: 0 var(--space-1);
    border: 0;
    background: none;
    box-shadow: none;
    text-align: left;
    font-size: var(--text-label);
  }
  .status-bar-chevron { margin-left: auto; display: inline-flex; transition: transform var(--motion-control) var(--ease-out); }
  .status-bar-chevron.open { transform: rotate(90deg); }
  .status-bar-review {
    flex: none;
    min-height: var(--control-height-compact);
    padding: 0 var(--space-3);
    border-color: var(--color-selected-border);
    border-radius: var(--radius-pill);
    background: var(--color-selected);
    color: var(--color-selected-text);
    font-size: var(--text-label);
  }
  .status-bar-warning {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-control);
    background: color-mix(in srgb, var(--color-danger) 14%, transparent);
    color: var(--color-text);
    font-size: var(--text-label);
  }
  .status-bar-warning button { min-height: var(--control-height-compact); padding: 0 var(--space-2); }
  .status-bar-detail { display: grid; gap: var(--space-3); padding: var(--space-2) var(--space-1) var(--space-1); border-top: var(--border-width) solid var(--color-border); }
  .status-bar-detail p { margin: 0; font-size: var(--text-label); }
  .status-bar-group { display: grid; gap: var(--space-2); }
  .status-bar-group h2 { margin: 0; color: var(--color-text-muted); font-size: var(--text-small); font-weight: var(--weight-semibold); letter-spacing: 0.04em; text-transform: uppercase; }
  .status-bar-item { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; gap: var(--space-3); font-size: var(--text-label); }
  .status-bar-item > span:first-child { display: grid; min-width: 0; }
  .status-bar-item progress { width: 8rem; height: 0.375rem; }
  .status-bar-item button { min-height: var(--control-height-compact); }
  .status-bar-check { display: flex; align-items: center; gap: var(--space-2); font-size: var(--text-label); }
  .status-bar-footer { display: flex; justify-content: flex-end; }
  @media (max-width: 40rem) {
    .status-bar-item { grid-template-columns: minmax(0, 1fr) auto; }
    .status-bar-item progress { grid-column: 1 / -1; width: 100%; }
  }
</style>
