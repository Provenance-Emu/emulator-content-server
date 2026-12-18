<script lang="ts">
  import { buildName, type ServerUpdatesView } from './lib/server-updates';

  let { updates }: { updates: ServerUpdatesView } = $props();
  const status = $derived($updates.status);
</script>

{#if status?.prompt && status.available}
  {@const id = status.available.id}
  <section aria-label="Server update available" class="update-prompt">
    <p>A server update is available. <strong title={status.available.version}>{buildName(status.available)}</strong></p>
    <div>
      <button class="primary" type="button" disabled={$updates.working} onclick={() => void updates.decide('install', id)}>Update now</button>
      <button type="button" disabled={$updates.working} onclick={() => void updates.decide('later', id)}>Later</button>
      <button type="button" disabled={$updates.working} onclick={() => void updates.decide('skip', id)}>Skip this version</button>
    </div>
    {#if $updates.error || status.message}<p class="problem" role="alert">{$updates.error ?? status.message}</p>{/if}
  </section>
{:else if status?.phase === 'downloading' || status?.phase === 'restarting'}
  <p role="status" class="update-prompt">{status.phase === 'downloading'
    ? 'Downloading and verifying the server update…'
    : 'Restarting the server…'}</p>
{/if}

<style>
  .update-prompt { padding: var(--space-3) var(--space-4); margin-block-end: var(--space-4); border: var(--border-width) solid currentColor; border-radius: var(--radius-control); }
  .update-prompt p:first-child { margin-top: 0; }
  .update-prompt div { display: flex; flex-wrap: wrap; gap: 0.5rem; }
</style>
