<script lang="ts">
  import Switch from './components/Switch.svelte';
  import { browserFeatures } from './lib/browser-features';
  import { allowed, setAllowed, type EmulationOption } from './lib/emulation-preferences';
  import { abilityHelp, browserKind, type BrowserScope } from './lib/this-browser';

  let { player = false }: { player?: boolean } = $props();
  const browser = browserKind(globalThis as unknown as BrowserScope);
  const secure = globalThis.isSecureContext === true;
  const features = browserFeatures();
  const probes = [
    ['wasm.simd', 'SIMD'],
    ['wasm.relaxedSimd', 'Relaxed SIMD'],
    ['wasm.memory64', 'Memory64'],
    ['wasm.threads', 'WebAssembly threads'],
  ] as const;
  let settings = $state({ largeDiscs: allowed('largeDiscs'), threads: allowed('threads') });
  let failed = $state(false);
  function change(option: EmulationOption, value: boolean) {
    failed = !setAllowed(option, value);
    if (!failed) settings[option] = value;
  }
</script>

<section aria-labelledby="emulation-heading">
  <h2 id="emulation-heading">Emulation on this device</h2>
  <Switch label="Allow large discs in memory" checked={settings.largeDiscs}
    detail="Let Flycast load CHD and CDI discs up to 2 GiB. Turn off to limit them to 512 MiB if Safari closes the game."
    onchange={value => change('largeDiscs', value)} />
  <Switch label="Allow threaded emulators" checked={settings.threads}
    detail="Allow cores that require shared memory. Dolphin still requires a browser on the server computer."
    onchange={value => change('threads', value)} />
  {#if failed}<p role="alert">This browser could not save the change.</p>{/if}
  <p class="dim">Changes apply at the next game launch. Compatible cores use SIMD automatically. Memory64 support does not raise the device’s memory limit.</p>
  <ul class="browser-abilities">
    {#each probes as [id, label]}
      {@const available = features.has(id)}
      {@const help = abilityHelp(id, { browser, secure })}
      <li><strong>{label}</strong> · {available ? 'Supported' : id === 'wasm.threads' && secure && !player ? 'Check in player' : 'Unavailable'}
        {#if !available && player && id === 'wasm.threads' && secure}
          <p>This player could not use shared memory and WebAssembly threads. Check that the server or proxy preserves cross-origin isolation.</p>
        {:else if !available && help && help.kind !== 'player'}<p>{help.text}</p>{/if}
      </li>
    {/each}
  </ul>
  {#if !player && secure}<a href="/play/?features">Check features on the isolated player page</a>{/if}
</section>
