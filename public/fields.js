export function styleSelects(root) {
  if (!HTMLElement.prototype.showPopover) return;
  for (const [index, select] of [...root.querySelectorAll('select')].entries()) {
    const label = select.closest('label');
    const name = [...label.childNodes].find(node => node.nodeType === Node.TEXT_NODE).textContent.trim();
    const wrapper = document.createElement('span');
    wrapper.className = 'cay-select';
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'cay-select-trigger';
    trigger.setAttribute('role', 'combobox');
    trigger.setAttribute('aria-expanded', 'false');
    const value = document.createElement('span');
    trigger.append(value);
    const menu = document.createElement('div');
    menu.id = 'cay-options-' + index;
    menu.className = 'cay-options';
    menu.setAttribute('role', 'listbox');
    menu.setAttribute('aria-label', name);
    menu.setAttribute('popover', 'manual');
    trigger.setAttribute('aria-controls', menu.id);
    select.after(wrapper);
    wrapper.append(trigger, menu);
    select.hidden = true;

    let active = 0;
    let options = [];
    let typed = '';
    let typedAt = 0;
    const isOpen = () => menu.matches(':popover-open');

    function activate(position) {
      active = position;
      options.forEach((option, i) => option.classList.toggle('is-current', i === active));
      trigger.setAttribute('aria-activedescendant', options[active].id);
      options[active].scrollIntoView({ block: 'nearest' });
    }

    function sync() {
      value.textContent = select.selectedOptions[0]?.textContent ?? '';
      trigger.setAttribute('aria-label', name + ', ' + value.textContent);
      trigger.disabled = !select.options.length;
      options = [...select.options].map((option, i) => {
        const row = document.createElement('div');
        row.id = menu.id + '-' + i;
        row.className = 'cay-option';
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(option.selected));
        row.textContent = option.textContent;
        row.addEventListener('pointerenter', () => { if (isOpen()) activate(i); });
        row.addEventListener('mousedown', event => event.preventDefault());
        row.addEventListener('click', () => choose(i));
        return row;
      });
      menu.replaceChildren(...options);
      if (isOpen() && options.length) activate(Math.max(0, select.selectedIndex));
    }

    function close() {
      if (!isOpen()) return;
      menu.hidePopover();
      trigger.setAttribute('aria-expanded', 'false');
      trigger.removeAttribute('aria-activedescendant');
      typed = '';
    }

    function open() {
      if (!options.length) return;
      const bounds = trigger.getBoundingClientRect();
      menu.style.width = Math.min(window.innerWidth - 16, Math.max(bounds.width, 152)) + 'px';
      menu.style.left = Math.max(8, Math.min(bounds.left, window.innerWidth - parseFloat(menu.style.width) - 8)) + 'px';
      menu.style.maxHeight = '';
      menu.showPopover();
      const below = window.innerHeight - bounds.bottom - 8;
      const above = bounds.top - 8;
      const opensAbove = below < menu.scrollHeight + 8 && above > below;
      menu.style.maxHeight = Math.max(44, (opensAbove ? above : below) - 6) + 'px';
      menu.style.top = (opensAbove ? bounds.top - menu.offsetHeight - 6 : bounds.bottom + 6) + 'px';
      trigger.setAttribute('aria-expanded', 'true');
      activate(Math.max(0, select.selectedIndex));
    }

    function choose(position) {
      select.selectedIndex = position;
      close();
      select.dispatchEvent(new Event('change', { bubbles: true }));
      trigger.focus({ preventScroll: true });
    }

    function keydown(event) {
      if (event.key === 'Tab') {
        close();
        return;
      }
      if (event.key === 'Escape' && isOpen()) {
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }
      if (['Enter', ' '].includes(event.key)) {
        event.preventDefault();
        if (isOpen()) choose(active);
        else open();
        return;
      }
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        if (!isOpen()) open();
        else if (event.key === 'Home') activate(0);
        else if (event.key === 'End') activate(options.length - 1);
        else activate(Math.max(0, Math.min(options.length - 1, active + (event.key === 'ArrowDown' ? 1 : -1))));
        return;
      }
      if (event.key.length === 1 && !event.altKey && !event.ctrlKey && !event.metaKey) {
        const now = performance.now();
        typed = (now - typedAt < 650 ? typed : '') + event.key.toLowerCase();
        typedAt = now;
        const match = options.findIndex(option => option.textContent.toLowerCase().startsWith(typed));
        if (match >= 0) {
          event.preventDefault();
          if (!isOpen()) open();
          activate(match);
        }
      }
    }

    trigger.addEventListener('keydown', keydown);
    trigger.addEventListener('click', () => isOpen() ? close() : open());
    trigger.addEventListener('blur', close);
    document.addEventListener('pointerdown', event => { if (!wrapper.contains(event.target)) close(); });
    window.addEventListener('resize', close);
    window.addEventListener('scroll', event => { if (event.target !== menu) close(); }, true);
    select.addEventListener('change', sync);
    new MutationObserver(sync).observe(select, { childList: true });
    sync();
  }
}
