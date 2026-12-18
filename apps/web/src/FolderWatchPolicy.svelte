<script lang="ts">
  import type { ContentClient, ContentRoot, FolderWatchPolicy } from '@ecs/client';
  import { onDestroy, onMount } from 'svelte';
  import { explain } from './lib/problems';
  import { inOrder, settled } from './lib/folder-saves';
  import Switch from './components/Switch.svelte';
  let { client, root, onrejected }: {
    client: ContentClient; root: Pick<ContentRoot, 'id' | 'label'>; onrejected?: (status: 401 | 403) => void;
  } = $props();
  let policy = $state<FolderWatchPolicy | null>(null);
  let busy = $state(true);
  let failure = $state<string | null>(null);
  /** The setting being saved. The switch shows it until the save ends, then the saved policy again,
   *  so a failed save puts the switch back where the policy is. */
  let proposed = $state<boolean | null>(null);
  let disposed = false;
  let revision = 0;
  const saves = $derived(`watch:${root.id}`);
  const descriptions: Record<FolderWatchPolicy['state'], string> = {
    off: 'Folder watching is off.',
    watching: 'Watching for folder changes.',
    polling: 'Checking periodically for folder changes.',
    offline: 'Folder is offline. Watching will recover when it returns.',
    scanning: 'Refreshing the folder index…',
    error: 'Folder watching needs attention. Recovery checks will retry.',
  };
  function reject(error: unknown) {
    failure = explain(error);
    const status = (error as { status?: number })?.status;
    if (status === 401 || status === 403) { policy = null; onrejected?.(status); }
  }
  async function load() {
    const current = ++revision;
    busy = true; failure = null; proposed = null;
    // A save from an earlier dialog for this folder may still be on its way; read what it left.
    try { await settled(saves); const value = await client.folderWatchPolicy(root.id); if (!disposed && current === revision) policy = value; }
    catch (error) { if (!disposed && current === revision) reject(error); }
    finally { if (!disposed && current === revision) busy = false; }
  }
  async function setEnabled(enabled: boolean) {
    const current = ++revision;
    busy = true; failure = null; proposed = enabled;
    try { const value = await inOrder(saves, () => client.setFolderWatchPolicy(root.id, { enabled })); if (!disposed && current === revision) policy = value; }
    catch (error) { if (!disposed && current === revision) reject(error); }
    finally { if (!disposed && current === revision) { busy = false; proposed = null; } }
  }
  onMount(() => { void load(); });
  onDestroy(() => { disposed = true; revision++; });
</script>
<p><strong>{root.label}</strong></p>
<p class="dim">The server notices files you add, change or move in this folder and updates the library on its own. It also rechecks now and then in case it missed something.</p>
{#if policy}
  <Switch
    checked={proposed ?? policy.enabled}
    disabled={busy}
    label="Watch this folder for changes"
    onchange={(enabled) => void setEnabled(enabled)}
  />
  <div class="watch-status">
    <p class="dim" role="status">{busy ? 'Updating…' : descriptions[policy.state]}</p>
    {#if !failure}<button type="button" class="small" disabled={busy} onclick={() => void load()} aria-label={`Refresh watching status for ${root.label}`}>Refresh</button>{/if}
  </div>
  {#if policy.lastScanAt}<p class="dim">Last automatic check: {new Date(policy.lastScanAt).toLocaleString()}</p>{/if}
  {#if policy.warning}<p role="alert" class="problem">{policy.warning}</p>{/if}
  <p class="dim">Tip: to catch files moved between folders, turn this on for every folder in the same library.</p>
{:else if busy}<p role="status">Loading watching settings…</p>{/if}
{#if failure}
  <p role="alert" class="problem">{failure}</p>
  <button type="button" disabled={busy} onclick={() => void load()}>Try again</button>
{/if}

<style>
  .watch-status { display: flex; align-items: center; gap: .75rem; }
  .watch-status p { margin: 0; }
</style>
