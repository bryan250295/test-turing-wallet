(() => {
  'use strict';

  const parameter = new URL(window.location.href).searchParams.get('learningMaterialsWallet');
  if (!parameter || !/^0x[0-9a-fA-F]{40}$/.test(parameter)) return;

  const fieldText = (input) => {
    const attributes = [input.getAttribute('aria-label'), input.getAttribute('placeholder')]
      .filter(Boolean)
      .join(' ');
    const ancestorText = [];
    let container = input.parentElement;
    for (let depth = 0; container && depth < 5; depth += 1, container = container.parentElement) {
      ancestorText.push(container.textContent ?? '');
    }
    return `${attributes} ${ancestorText.join(' ')}`;
  };

  const findWalletInput = () => [...document.querySelectorAll('input')].find((input) => {
    const type = (input.getAttribute('type') || 'text').toLowerCase();
    return ['text', 'search', ''].includes(type) && /wallet address|ens name/i.test(fieldText(input));
  });

  const fill = () => {
    const input = findWalletInput();
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!setter) return false;
    setter.call(input, parameter);
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: parameter }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new Event('blur', { bubbles: true }));
    input.scrollIntoView({ block: 'center', behavior: 'smooth' });
    input.focus({ preventScroll: true });
    try {
      window.history.replaceState(window.history.state, document.title, window.location.pathname);
    } catch {
      // The value is already filled; URL cleanup is optional.
    }
    return true;
  };

  if (fill()) return;
  const observer = new MutationObserver(() => {
    if (!fill()) return;
    observer.disconnect();
    clearTimeout(timeout);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  const timeout = setTimeout(() => observer.disconnect(), 30_000);
})();
