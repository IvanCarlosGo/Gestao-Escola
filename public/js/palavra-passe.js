// Campo de palavra-passe com "Gerar" e "Copiar" (views/partials/campo-palavra-passe.ejs).
// A palavra-passe gerada evita caracteres fáceis de confundir (0/O, 1/l/I) para se poder ditar ou copiar à mão.
(() => {
  if (window.__palavraPasseIniciado) return; // o partial pode aparecer mais de uma vez na página
  window.__palavraPasseIniciado = true;

  const LETRAS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz';
  const DIGITOS = '23456789';
  const TODOS = LETRAS + DIGITOS;

  function aleatorio(n) {
    // Rejeição para não enviesar a distribuição
    const limite = Math.floor(0x100000000 / n) * n;
    const buf = new Uint32Array(1);
    do crypto.getRandomValues(buf); while (buf[0] >= limite);
    return buf[0] % n;
  }

  // 12 caracteres, com pelo menos uma maiúscula, uma minúscula e um dígito
  function gerar() {
    const escolher = (conjunto) => conjunto[aleatorio(conjunto.length)];
    const chars = [escolher('ABCDEFGHJKLMNPQRSTUVWXYZ'), escolher('abcdefghijkmnpqrstuvwxyz'), escolher(DIGITOS)];
    while (chars.length < 12) chars.push(escolher(TODOS));
    for (let i = chars.length - 1; i > 0; i--) {
      const j = aleatorio(i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join('');
  }

  function avisar(botao, texto) {
    const original = botao.getAttribute('title');
    botao.setAttribute('title', texto);
    botao.classList.add('copiado');
    setTimeout(() => {
      botao.setAttribute('title', original);
      botao.classList.remove('copiado');
    }, 1500);
  }

  document.addEventListener('click', async (e) => {
    const botao = e.target.closest('[data-palavra-passe] [data-gerar], [data-palavra-passe] [data-copiar]');
    if (!botao) return;
    const campo = botao.closest('[data-palavra-passe]').querySelector('input');

    if (botao.hasAttribute('data-gerar')) {
      campo.value = gerar();
      campo.dispatchEvent(new Event('input', { bubbles: true }));
      campo.focus();
      campo.select();
      return;
    }

    if (!campo.value) return campo.focus();
    try {
      await navigator.clipboard.writeText(campo.value);
    } catch {
      campo.select();
      document.execCommand('copy');
    }
    avisar(botao, 'Copiada!');
  });
})();
