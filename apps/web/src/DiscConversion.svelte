<script lang="ts">
  import { onMount } from 'svelte';
  import type { ContentClient } from '@ecs/client';
  import { explain } from './lib/problems';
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
  let working = $state(false);
  let failure = $state('');
  let message = $state('');

  onMount(() => {
    let mounted = true;
    void client.folderDiscConversion(rootId).then(policy => {
      if (!mounted) return;
      enabled = policy.enabled;
      keepOriginals = policy.keepOriginals;
    }).catch(error => {
      if (mounted) failure = explain(error);
    }).finally(() => {
      if (mounted) loading = false;
    });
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
      await client.setFolderDiscConversion(rootId, next);
      message = next.enabled ? 'Discs will be compressed after the next folder check.' : 'Disc compression is off for this folder.';
    } catch (error) {
      enabled = previous.enabled;
      keepOriginals = previous.keepOriginals;
      failure = explain(error);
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
        await client.setFolderDiscConversion(rootId, { enabled, keepOriginals });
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
      disabled={loading || working}
      label="Compress discs after each folder check"
      detail="Only discs that convert and verify cleanly are changed."
      onchange={(value) => void save({ enabled: value, keepOriginals })}
    />
    <Switch
      checked={keepOriginals}
      disabled={loading || working}
      label="Keep the original disc files"
      detail={keepOriginals ? 'Originals move to a hidden .ecs-chd folder next to the new CHD.' : 'The verified CHD replaces the original files.'}
      onchange={(value) => void save({ enabled, keepOriginals: value })}
    />
  </div>
{/if}
{#if failure}<p role="alert" class="problem">{failure}</p>{/if}
{#if message}<p role="status">{message}</p>{/if}

<style>
  .disc-conversion { display: grid; gap: .65rem; }
</style>
