<script lang="ts" module>
  export interface MenuAction {
    label: string;
    detail?: string;
    disabled?: boolean;
    onselect: () => void;
  }
</script>

<script lang="ts">
  // The less frequent actions of one row, behind a single "More" button.
  // A native popover sits in the top layer, so a scrolling table never clips it.
  import { menuWasOpen, scrollMovesTrigger } from '../lib/action-menu';
  import Icon from './Icon.svelte';

  let { label, actions }: { label: string; actions: MenuAction[] } = $props();

  const id = `menu-${Math.random().toString(36).slice(2, 10)}`;
  let trigger = $state<HTMLButtonElement>();
  let menu = $state<HTMLDivElement>();
  let open = $state(false);
  // A press outside an open popover light-dismisses it before the click arrives, the trigger's
  // own press included, so remember whether the menu was open when the press began. `open` lags
  // the popover by one toggle event, so it still reads open if the dismissal came first.
  let openAtPress = false;

  function items(): HTMLButtonElement[] {
    return [...(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];
  }
  function place() {
    if (!trigger || !menu) return;
    const box = trigger.getBoundingClientRect();
    const width = menu.offsetWidth;
    const below = box.bottom + 4 + menu.offsetHeight <= window.innerHeight;
    menu.style.left = `${Math.max(8, Math.min(box.right - width, window.innerWidth - width - 8))}px`;
    menu.style.top = below ? `${box.bottom + 4}px` : `${Math.max(8, box.top - 4 - menu.offsetHeight)}px`;
  }
  function show(focus: 'first' | 'last' = 'first') {
    if (!menu) return;
    if (!isOpen()) menu.showPopover();
    place();
    const list = items();
    (focus === 'first' ? list[0] : list.at(-1))?.focus();
  }
  function isOpen() {
    return menu?.matches(':popover-open') ?? false;
  }
  function hide(returnFocus = true, preventScroll = false) {
    if (!menu) return;
    if (isOpen()) menu.hidePopover();
    if (returnFocus) trigger?.focus({ preventScroll });
  }
  function onTriggerClick(event: MouseEvent) {
    const wasOpen = menuWasOpen(event.detail, openAtPress, isOpen());
    openAtPress = false;
    if (wasOpen) hide();
    else show();
  }
  function choose(action: MenuAction) {
    hide();
    action.onselect();
  }
  function onTriggerKey(event: KeyboardEvent) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      show(event.key === 'ArrowDown' ? 'first' : 'last');
    }
  }
  function onMenuKey(event: KeyboardEvent) {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const move = (index: number) => list[(index + list.length) % list.length]?.focus();
    if (event.key === 'ArrowDown') move(at + 1);
    else if (event.key === 'ArrowUp') move(at - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(list.length - 1);
    else if (event.key === 'Escape') hide();
    else if (event.key === 'Tab') {
      // Let Tab move focus on as usual; only close the menu.
      hide(false);
      return;
    } else return;
    event.preventDefault();
  }
  $effect(() => {
    if (!open) return;
    // Scrolling or resizing moves the trigger, so close the menu. If focus was inside it, hand
    // focus back to the trigger rather than leave it on a button that is no longer shown, without
    // scrolling the page back to where the reader just left.
    const close = () => hide(!!menu && menu.contains(document.activeElement), true);
    // The menu's own list scrolls when it is taller than the window; that leaves it open.
    const scrolled = (event: Event) => {
      if (scrollMovesTrigger(menu, event.target)) close();
    };
    window.addEventListener('resize', close);
    window.addEventListener('scroll', scrolled, true);
    return () => {
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', scrolled, true);
    };
  });
</script>

<button
  bind:this={trigger}
  type="button"
  class="icon-only small quiet action-menu-trigger"
  aria-label={label}
  title={label}
  aria-haspopup="menu"
  aria-expanded={open}
  aria-controls={id}
  onpointerdown={() => (openAtPress = open || isOpen())}
  onclick={onTriggerClick}
  onkeydown={onTriggerKey}
>
  <Icon name="more" />
</button>
<div
  bind:this={menu}
  {id}
  class="action-menu"
  role="menu"
  aria-label={label}
  popover="auto"
  tabindex="-1"
  ontoggle={(event) => (open = (event as ToggleEvent).newState === 'open')}
  onkeydown={onMenuKey}
>
  {#each actions as action (action.label)}
    <button type="button" role="menuitem" disabled={action.disabled} onclick={() => choose(action)}>
      <span>{action.label}</span>
      {#if action.detail}<small>{action.detail}</small>{/if}
    </button>
  {/each}
</div>
