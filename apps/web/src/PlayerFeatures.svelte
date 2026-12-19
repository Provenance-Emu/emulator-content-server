<script lang="ts">
  import EmulationSettings from './EmulationSettings.svelte';
</script>

<main class="player-probes">
  <h1>Player feature check</h1>
  <EmulationSettings player />
  <a href="/ui/">Back to library</a>
</main>

<style>
  .player-probes { max-width: 44rem; margin: auto; padding: 1rem; overflow: auto; max-height: 100dvh; }
</style>
