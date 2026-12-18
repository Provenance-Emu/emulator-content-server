<script lang="ts">
  import { onMount } from 'svelte';
  import type { ContentClient } from '@ecs/client';
  import { explain } from './lib/problems';
  import { inOrder, settled } from './lib/folder-saves';
  import Switch from './components/Switch.svelte';

  let { client, rootId, sourceId, onconverted = () => {} }: {
    client: ContentClient;
    rootId: string;
    sourceId?: string;
    onconverted?: () => void;
  } = $props();

  let enabled = $state(false);
  let keepOriginals = $state(false);
  let loading = $state(true);
  /** The folder's settings were read, so the switches show what the server has. */
  let loaded = $state(false);
  let working = $state(false);
  let failure = $state('');
  let message = $state('');

  let mounted = true;
  const saves = $derived(`disc:${rootId}`);
  async function read() {
    // A save from an earlier dialog for this folder may still be on its way; read what it left.
    await settled(saves);
    const policy = await client.folderDiscConversion(rootId);
    if (!mounted) return;
    enabled = policy.enabled;
    keepOriginals = policy.keepOriginals;
    loaded = true;
  }

  /** Reads the folder's settings; the switches stay off until a read works. */
  async function load() {
    loading = true;
    failure = '';
    message = '';
    try {
      await read();
    } catch (error) {
      if (mounted) failure = explain(error);
    } finally {
      if (mounted) loading = false;
    }
  }

  onMount(() => {
    void load();
    return () => { mounted = false; };
  });

  // Folder settings save as soon as a switch changes; converting one game stays an explicit button.
  async function save(next: { enabled: boolean; keepOriginals: boolean }) {
    const previous = { enabled, keepOriginals };
    enabled = next.enabled;
    keepOriginals = next.keepOriginals;
    working = true;
    failure = '';
    message = '';
    try {
      await inOrder(saves, () => client.setFolderDiscConversion(rootId, next));
      message = next.enabled ? 'Discs will be compressed after the next folder check.' : 'Disc compression is off for this folder.';
    } catch (error) {
      failure = explain(error);
      // The save may have reached the server even though the answer didn't, so show what it has.
      try {
        await read();
      } catch {
        enabled = previous.enabled;
        keepOriginals = previous.keepOriginals;
        loaded = false;
        failure = `${failure} The current setting couldn't be read.`;
      }
    } finally {
      working = false;
    }
  }

  async function apply() {
    working = true;
    failure = '';
    message = '';
    try {
      if (sourceId) {
        const converted = await client.convertSourceDisc(sourceId, { keepOriginals });
        message = `Converted to ${converted.name}.`;
        onconverted();
      } else {
        const next = { enabled, keepOriginals };
        await inOrder(saves, () => client.setFolderDiscConversion(rootId, next));
        message = enabled ? 'Conversion will run after the next folder scan.' : 'Automatic conversion is off.';
      }
    } catch (error) {
      failure = explain(error);
    } finally {
      working = false;
    }
  }
</script>

<p class="dim">CHD is a compressed disc image. It turns a CD or DVD game's .bin/.cue or .iso files into one smaller file that emulators play directly, and usually takes noticeably less space.</p>
{#if sourceId}
  <form class="disc-conversion" onsubmit={(event) => { event.preventDefault(); void apply(); }}>
    <label><input type="checkbox" bind:checked={keepOriginals} disabled={loading || working} /> Keep original disc files</label>
    <small class="dim">{keepOriginals ? 'Originals move to a hidden .ecs-chd folder next to the new CHD.' : 'The verified CHD replaces the original disc files.'}</small>
    <div><button type="submit" disabled={loading || working}>{working ? 'Converting…' : 'Convert to CHD'}</button></div>
  </form>
{:else}
  <div class="disc-conversion">
    <Switch
      checked={enabled}
      disabled={loading || working || !loaded}
      label="Compress discs after each folder check"
      detail="Only discs that convert and verify cleanly are changed."
      onchange={(value) => void save({ enabled: value, keepOriginals })}
    />
    <Switch
      checked={keepOriginals}
      disabled={loading || working || !loaded}
      label="Keep the original disc files"
      detail={keepOriginals ? 'Originals move to a hidden .ecs-chd folder next to the new CHD.' : 'The verified CHD replaces the original files.'}
      onchange={(value) => void save({ enabled, keepOriginals: value })}
    />
  </div>
{/if}
{#if failure}<p role="alert" class="problem">{failure}</p>{/if}
{#if !sourceId && !loading && !loaded}
  <div><button type="button" class="small" disabled={working} onclick={() => void load()}>Try again</button></div>
{/if}
{#if message}<p role="status">{message}</p>{/if}

<style>
  .disc-conversion { display: grid; gap: .65rem; }
</style>
