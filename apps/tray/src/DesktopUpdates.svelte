<script lang="ts">
  import { invoke } from '@tauri-apps/api/core';
  import { onMount } from 'svelte';
  import { createDesktopUpdates } from './lib/desktop-updates';
  import { openExternal } from './lib/windows';

  const appUpdates = createDesktopUpdates(check => invoke('desktop_update_status', { check }));
  onMount(appUpdates.start);
</script>

<section aria-label="Desktop app updates">
  <h2>Desktop app updates</h2>
  {#if $appUpdates}
    {#if $appUpdates.build}<p>Installed <strong>{$appUpdates.build}</strong> · {$appUpdates.channel}</p>{/if}
    {#if $appUpdates.checked}<p>Last checked {new Date($appUpdates.checked * 1000).toLocaleString()}</p>{/if}
    <p role="status">{$appUpdates.message}</p>
    {#if $appUpdates.channel !== 'disabled'}
      <p>While running, the app checks hourly and restarts after installing a verified update.</p>
      <button type="button" disabled={!$appUpdates.canCheck} onclick={() => void appUpdates.check()}>Check and install now</button>
    {/if}
    <button type="button" onclick={() => $appUpdates && void openExternal($appUpdates.release)}>Open desktop downloads</button>
  {:else if $appUpdates === null}
    <p role="alert">Could not read the desktop updater status.</p>
  {:else}<p>Reading desktop updater status…</p>{/if}
</section>
