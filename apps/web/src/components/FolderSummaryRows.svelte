<script lang="ts">
  import type { ContentRoot, ContentRootSummary } from '@ecs/client';
  let {
    summaries,
    onview,
    scanFailures = {}, busy = false, onremove, onassign,
  }: {
    summaries: ContentRootSummary[];
    onview: (rootId: string, libraryId: string | null) => void;
    scanFailures?: Record<string, string>; busy?: boolean;
    onremove?: (root: ContentRoot) => void; onassign?: (root: ContentRoot) => void;
  } = $props();
</script>

{#if !summaries.length}<p class="dim">
    No library folders. Files stay in their server folders when indexed.
  </p>{:else}
  <div class="table-scroll">
    <table class="folder-rows">
      <thead>
        <tr>
          <th>Library folder</th>
          <th>Availability</th>
          <th>Last file check</th>
          <th class="numeric">Indexed files</th>
          <th><span class="visually-hidden">Actions</span></th>
        </tr>
      </thead>
      <tbody>
        {#each summaries as summary (summary.root.id)}<tr>
            <td>
              <strong>{summary.root.label}</strong>
              <br />
              <span class="path">{summary.root.path}</span>
            </td>
            <td>
              <span class="status-pill {summary.online === false ? 'danger' : summary.online ? 'positive' : ''}">{summary.online === null ? 'Unknown' : summary.online ? 'Online' : 'Offline'}</span>
              <small class="dim">
                Checked: {summary.lastCheckAt
                  ? new Date(summary.lastCheckAt).toLocaleString()
                  : 'Not checked'}
              </small>
            </td>
            <td>
              <span>{scanFailures[summary.root.id] || summary.scanState === 'failed' ? 'File check stopped' : summary.scanState === 'pending' ? 'Checking files…' : !summary.lastScanAt ? 'Waiting for first check' : 'Files checked'}</span>
              <small class="dim">
                {summary.lastScanAt ? new Date(summary.lastScanAt).toLocaleString() : 'Not checked'}
              </small>
            </td>
            <td class="numeric">{summary.indexedFileCount.toLocaleString()}</td>
            <td>
              <div class="row-actions">
                <button type="button" class="small" aria-label={`View files in ${summary.root.label}`} onclick={() => onview(summary.root.id, summary.root.libraryId)}>View files</button>
                {#if onassign && summary.root.libraryId === null}<button type="button" class="small" disabled={busy} aria-label={`Assign ${summary.root.label}`} onclick={() => onassign?.(summary.root)}>Assign to library</button>{/if}
                {#if onremove}<button type="button" class="small" disabled={busy} aria-label={`Disconnect ${summary.root.label}`} onclick={() => onremove?.(summary.root)}>Disconnect</button>{/if}
              </div>
            </td>
          </tr>{/each}
      </tbody>
    </table>
  </div>{/if}
