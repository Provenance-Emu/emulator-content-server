<script lang="ts">
  import type { LibraryJobItem } from '@ecs/client';
  import { onMount } from 'svelte';
  import { type FastReviewController, type ReviewChoice, type ReviewRow, highConfidence, reviewRows } from '../lib/fast-review';
  import Icon from './Icon.svelte';

  let {
    review,
    items,
    nameOf,
    loadingMore = false,
    onclose,
    ondetails,
  }: {
    review: FastReviewController;
    /** Every game in this run that waits for a decision. */
    items: LibraryJobItem[];
    nameOf: (item: LibraryJobItem) => string;
    loadingMore?: boolean;
    onclose: () => void;
    /** Opens the full one-game review for anything the quick choices can't settle. */
    ondetails: (item: LibraryJobItem) => void;
  } = $props();

  const CONFIDENCE: Record<string, [string, string]> = {
    checksum: ['File ID match', 'positive'],
    local: ['Catalog match', 'active'],
    name: ['Name match', 'attention'],
  };

  const rows = $derived(reviewRows(items, nameOf));
  const open = $derived(rows.filter((row) => !$review.done[row.id]));
  const loadedFor = (row: ReviewRow) => $review.loaded[row.items[0]?.sourceId ?? ''];
  const choicesFor = (row: ReviewRow): ReviewChoice[] => loadedFor(row)?.choices ?? [];
  const sure = $derived(open.filter((row) => loadedFor(row)?.status === 'ready' && highConfidence(choicesFor(row))));
  const loading = $derived(open.filter((row) => !loadedFor(row) || loadedFor(row)?.status === 'loading').length);

  let cursor = $state(0);
  let picking = $state<string | null>(null);
  let picked = $state<Record<string, number>>({});
  let selected = $state<Record<string, boolean>>({});
  let zoom = $state<{ url: string; title: string } | null>(null);
  const current = $derived(open[Math.min(cursor, Math.max(0, open.length - 1))]);
  const selectedRows = $derived(open.filter((row) => selected[row.id]));
  const rowElements: Record<string, HTMLElement> = {};

  $effect(() => {
    if (cursor > open.length - 1) cursor = Math.max(0, open.length - 1);
  });

  function choiceIndex(row: ReviewRow) {
    return picked[row.id] ?? 0;
  }
  function move(by: number) {
    cursor = Math.max(0, Math.min(open.length - 1, cursor + by));
    const row = open[cursor];
    if (row) rowElements[row.id]?.scrollIntoView({ block: 'nearest' });
  }
  function accept(row: ReviewRow, index = choiceIndex(row)) {
    picking = null;
    void review.accept(row, index);
  }
  function acceptSure() {
    void review.acceptMany(sure.map((row) => ({ row })));
  }
  function acceptSelected() {
    const list = selectedRows.filter((row) => choicesFor(row).length);
    selected = {};
    void review.acceptMany(list.map((row) => ({ row, index: choiceIndex(row) })));
  }
  function pick(row: ReviewRow, index: number) {
    picked = { ...picked, [row.id]: index };
    accept(row, index);
  }

  function keydown(event: KeyboardEvent) {
    if (zoom) {
      if (event.key === 'Escape') zoom = null;
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, select, textarea, [contenteditable="true"]')) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      void review.undo();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const row = current;
    if (event.key === 'ArrowDown' || event.key === 'j') {
      event.preventDefault();
      move(1);
    } else if (event.key === 'ArrowUp' || event.key === 'k') {
      event.preventDefault();
      move(-1);
    } else if (event.key === 'Enter' && row && !target?.closest('button, a')) {
      event.preventDefault();
      if (choicesFor(row).length) accept(row);
    } else if (event.key.toLowerCase() === 's' && row) {
      event.preventDefault();
      void review.skip(row);
    } else if (event.key.toLowerCase() === 'z') {
      event.preventDefault();
      void review.undo();
    } else if (event.key === 'x' && row) {
      selected = { ...selected, [row.id]: !selected[row.id] };
    } else if (/^[1-9]$/.test(event.key) && row) {
      const index = Number(event.key) - 1;
      if (choicesFor(row)[index]) {
        event.preventDefault();
        pick(row, index);
      }
    }
  }

  onMount(() => () => void review.finish());
</script>

<svelte:window onkeydown={keydown} />

<div class="fast-review">
  <header class="fast-review-top">
    <button type="button" onclick={onclose}><Icon name="back" /> Back to job results</button>
    <div class="fast-review-progress" role="status">
      <strong>{open.length.toLocaleString()} of {rows.length.toLocaleString()} left</strong>
      {#if loading}<span class="dim">Loading suggestions for {loading.toLocaleString()}…</span>{:else if loadingMore}<span class="dim">Loading more games…</span>{/if}
    </div>
    <progress max={Math.max(1, rows.length)} value={rows.length - open.length} aria-label="Review progress"></progress>
  </header>

  <div class="fast-review-bar" role="toolbar" aria-label="Review actions">
    <button type="button" class="primary" disabled={!!$review.busy || !sure.length} onclick={acceptSure}>
      <Icon name="check" /> Accept {sure.length.toLocaleString()} sure {sure.length === 1 ? 'match' : 'matches'}
    </button>
    {#if selectedRows.length}
      <button type="button" disabled={!!$review.busy} onclick={acceptSelected}>Accept {selectedRows.length.toLocaleString()} selected</button>
      <button type="button" class="quiet" onclick={() => (selected = {})}>Clear selection</button>
    {/if}
    <button type="button" class="quiet" disabled={!$review.last || !!$review.busy} onclick={() => void review.undo()}>
      Undo{#if $review.last}&nbsp;{$review.last.kind === 'accept' ? 'accept' : 'skip'}{#if $review.last.rowIds.length > 1}&nbsp;of {$review.last.rowIds.length}{/if}{/if}
    </button>
  </div>
  <p class="fast-review-keys dim">
    Sure matches were found by file ID or a local catalog with no close second. Keys: <kbd>↑</kbd><kbd>↓</kbd> move, <kbd>Return</kbd> accept,
    <kbd>1</kbd>–<kbd>9</kbd> pick, <kbd>S</kbd> skip, <kbd>X</kbd> select, <kbd>Z</kbd> undo.
  </p>
  {#if $review.failure}<p role="alert" class="problem">{$review.failure}</p>{/if}

  {#if !open.length}
    <div class="fast-review-empty">
      <p><strong>{rows.length ? 'All caught up.' : 'Nothing here needs review.'}</strong></p>
      {#if rows.length}<p class="dim">Skipped games stay in the job results for later.</p>{/if}
      <button type="button" class="primary" onclick={onclose}>Back to job results</button>
    </div>
  {:else}
    <ul class="fast-review-list" aria-label="Games to review">
      {#each open as row, position (row.id)}
        {@const loaded = loadedFor(row)}
        {@const list = choicesFor(row)}
        {@const index = Math.min(choiceIndex(row), Math.max(0, list.length - 1))}
        {@const best = list[index]}
        {@const cover = best?.cover ? $review.covers[best.cover.id] : undefined}
        {@const busy = $review.busy === row.id}
        <li
          bind:this={rowElements[row.id]}
          class="fast-review-row"
          class:current={current?.id === row.id}
          class:busy
          aria-current={current?.id === row.id ? 'true' : undefined}
          onpointerdown={() => (cursor = position)}
        >
          <label class="fast-review-select">
            <input type="checkbox" bind:checked={selected[row.id]} aria-label={`Select ${row.name}`} />
          </label>
          {#if cover && best}
            <button type="button" class="fast-review-cover" aria-label={`Show the cover for ${best.title} larger`} onclick={() => (zoom = { url: cover, title: best.title })}>
              <img src={cover} alt="" loading="lazy" />
            </button>
          {:else}
            <div class="fast-review-cover empty" aria-hidden="true">{loaded?.status === 'loading' || !loaded ? '…' : 'No cover'}</div>
          {/if}
          <div class="fast-review-body">
            <p class="fast-review-file dim">{row.name}{#if row.items.length > 1}&nbsp;· {row.items.length} parts{/if}</p>
            {#if !loaded || loaded.status === 'loading'}
              <p class="dim">Finding the best match…</p>
            {:else if loaded.status === 'failed'}
              <p class="problem">{loaded.failure}</p>
            {:else if !best}
              <p class="dim">No suggestion to accept. Open the details to search by hand.</p>
            {:else}
              <h4>{best.title}</h4>
              <p class="fast-review-meta">
                {#if best.system}<span>{best.system}</span>{/if}
                {#if best.year}<span>{best.year}</span>{/if}
                <span class={`status-pill ${CONFIDENCE[best.confidence]?.[1] ?? ''}`}>{CONFIDENCE[best.confidence]?.[0] ?? best.confidence}</span>
                {#if list.length > 1}<span class="dim">{list.length - 1} other {list.length === 2 ? 'title' : 'titles'}</span>{/if}
              </p>
            {/if}
            {#if picking === row.id && list.length > 1}
              <ol class="fast-review-alternatives" aria-label={`Other titles for ${row.name}`}>
                {#each list as choice, number}
                  {@const thumb = choice.cover ? $review.covers[choice.cover.id] : undefined}
                  <li>
                    <button type="button" class:chosen={number === index} disabled={!!$review.busy} onclick={() => pick(row, number)}>
                      <kbd>{number + 1}</kbd>
                      {#if thumb}<img src={thumb} alt="" />{/if}
                      <span><strong>{choice.title}</strong><span class="dim">{[choice.system, choice.year, CONFIDENCE[choice.confidence]?.[0]].filter(Boolean).join(' · ')}</span></span>
                    </button>
                  </li>
                {/each}
              </ol>
            {/if}
          </div>
          <div class="fast-review-actions">
            {#if loaded?.status === 'failed'}
              <button type="button" onclick={() => row.items.forEach((item) => review.retry(item))}>Try again</button>
            {:else}
              <button type="button" class="primary" disabled={!best || !!$review.busy} onclick={() => accept(row)}>{busy ? 'Saving…' : 'Accept'}</button>
            {/if}
            <button type="button" disabled={!!$review.busy} onclick={() => void review.skip(row)}>Skip</button>
            {#if list.length > 1}
              <button type="button" class="quiet" aria-expanded={picking === row.id} onclick={() => (picking = picking === row.id ? null : row.id)}>Pick another</button>
            {/if}
            <button type="button" class="quiet" onclick={() => row.items[0] && ondetails(row.items[0])}>Details</button>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</div>

{#if zoom}
  <!-- A click anywhere or Escape closes the larger cover. -->
  <button type="button" class="fast-review-zoom" aria-label="Close the larger cover" onclick={() => (zoom = null)}>
    <img src={zoom.url} alt={`Cover for ${zoom.title}`} />
    <span>{zoom.title}</span>
  </button>
{/if}

<style>
  .fast-review { display: grid; gap: var(--space-3); }
  .fast-review-top {
    position: sticky;
    top: 0;
    z-index: 2;
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: center;
    gap: var(--space-2) var(--space-4);
    padding: var(--space-2) 0;
    background: var(--color-surface);
  }
  .fast-review-top progress { grid-column: 1 / -1; width: 100%; height: 0.375rem; }
  .fast-review-progress { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--space-1) var(--space-3); font-size: var(--text-label); }
  .fast-review-bar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
  .fast-review-keys { margin: 0; font-size: var(--text-small); }
  kbd {
    display: inline-block;
    min-width: 1.4em;
    margin: 0 0.1em;
    padding: 0 0.3em;
    border: var(--border-width) solid var(--color-border-strong);
    border-radius: var(--radius-sm);
    font: var(--text-small) / 1.4 var(--font-mono);
    text-align: center;
  }
  .fast-review-list { display: grid; gap: var(--space-2); margin: 0; padding: 0; list-style: none; }
  .fast-review-row {
    display: grid;
    grid-template-columns: auto 7.5rem minmax(0, 1fr) auto;
    align-items: start;
    gap: var(--space-3);
    padding: var(--space-3);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-panel);
    background: var(--color-surface);
    transition: border-color var(--motion-control) var(--ease-out);
  }
  .fast-review-row.current { border-color: var(--color-selected-border); box-shadow: 0 0 0 1px var(--color-selected-border); }
  .fast-review-row.busy { opacity: 0.7; }
  .fast-review-select { padding-top: var(--space-1); }
  .fast-review-cover {
    display: grid;
    place-items: center;
    width: 7.5rem;
    aspect-ratio: 3 / 4;
    padding: 0;
    overflow: hidden;
    border: var(--border-width) solid var(--color-artwork-border);
    border-radius: var(--radius-control);
    background: linear-gradient(var(--color-artwork-start), var(--color-artwork-end));
    color: var(--color-artwork-text-muted);
    font-size: var(--text-small);
    cursor: zoom-in;
  }
  .fast-review-cover.empty { cursor: default; }
  .fast-review-cover img { width: 100%; height: 100%; object-fit: contain; transition: transform var(--motion-surface) var(--ease-out); }
  @media (hover: hover) {
    .fast-review-cover:hover img { transform: scale(1.06); }
  }
  .fast-review-body { display: grid; gap: var(--space-1); min-width: 0; }
  .fast-review-body > * { margin: 0; }
  .fast-review-body h4 { font-size: var(--text-title); overflow-wrap: anywhere; }
  .fast-review-file { font-size: var(--text-small); overflow-wrap: anywhere; }
  .fast-review-meta { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1) var(--space-3); font-size: var(--text-label); }
  .fast-review-actions { display: grid; gap: var(--space-2); min-width: 7.5rem; }
  .fast-review-alternatives { display: grid; gap: var(--space-1); margin: var(--space-2) 0 0; padding: 0; list-style: none; }
  .fast-review-alternatives button {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    width: 100%;
    min-height: var(--control-height-desktop);
    padding: var(--space-1) var(--space-2);
    text-align: left;
  }
  .fast-review-alternatives button.chosen { border-color: var(--color-selected-border); background: var(--color-selected); }
  .fast-review-alternatives img { width: 2rem; height: 2.6rem; object-fit: contain; border-radius: var(--radius-sm); }
  .fast-review-alternatives span { display: grid; min-width: 0; }
  .fast-review-alternatives .dim { font-size: var(--text-small); }
  .fast-review-empty { display: grid; justify-items: start; gap: var(--space-2); padding: var(--space-6) 0; }
  .fast-review-empty p { margin: 0; }
  .fast-review-zoom {
    position: fixed;
    inset: 0;
    z-index: 50;
    display: grid;
    place-items: center;
    align-content: center;
    gap: var(--space-3);
    width: 100%;
    height: 100%;
    padding: var(--space-6);
    border: 0;
    border-radius: 0;
    background: var(--color-backdrop);
    color: var(--color-text);
    cursor: zoom-out;
  }
  .fast-review-zoom img { max-width: min(36rem, 90vw); max-height: 80vh; object-fit: contain; border-radius: var(--radius-control); box-shadow: var(--shadow-popover); }
  @media (max-width: 40rem) {
    .fast-review-row { grid-template-columns: auto 5.5rem minmax(0, 1fr); }
    .fast-review-cover { width: 5.5rem; }
    .fast-review-actions { grid-column: 1 / -1; display: flex; flex-wrap: wrap; min-width: 0; }
    .fast-review-actions button { flex: 1 1 auto; }
  }
</style>
