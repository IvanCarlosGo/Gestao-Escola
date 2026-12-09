// Seletor com pesquisa: transforma todos os <select> do site num campo onde se escreve parte do nome.
// (data-pesquisa="texto" muda o texto de ajuda; data-sem-pesquisa deixa o <select> normal, ex: linhas copiadas por script)
// - Ignora acentos e maiúsculas; várias palavras filtram em conjunto ("ana mart" encontra "Ana Sofia Martins").
// - Teclado: ↑/↓ para escolher, Enter para confirmar, Esc para cancelar.
// - O <select> original continua no formulário (escondido) e recebe o valor e o evento "change",
//   por isso os formulários e os scripts que já o usam funcionam como antes. Mudanças às opções
//   (ex: o editor de horários reconstrói a lista) são detetadas automaticamente.
(() => {
  const MAX_RESULTADOS = 80; // com centenas de professores, mostra os primeiros e pede para escrever mais

  const normalizar = (texto) => String(texto || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().trim();

  function ativar(select) {
    if (select.dataset.pesquisaAtiva) return;
    select.dataset.pesquisaAtiva = '1';

    const caixa = document.createElement('div');
    caixa.className = 'pesquisa-select';
    select.parentNode.insertBefore(caixa, select);
    caixa.appendChild(select);
    select.classList.add('pesquisa-select-original');
    select.tabIndex = -1;
    select.setAttribute('aria-hidden', 'true');

    const entrada = document.createElement('input');
    entrada.type = 'text';
    entrada.className = 'pesquisa-select-entrada';
    entrada.autocomplete = 'off';
    entrada.spellcheck = false;
    entrada.setAttribute('role', 'combobox');
    entrada.setAttribute('aria-autocomplete', 'list');
    entrada.setAttribute('aria-expanded', 'false');
    if (select.id) {
      // O <label for="..."> passa a apontar para o campo de pesquisa
      entrada.id = `${select.id}Pesquisa`;
      const label = document.querySelector(`label[for="${CSS.escape(select.id)}"]`);
      if (label) label.htmlFor = entrada.id;
    }
    caixa.insertBefore(entrada, select);

    const lista = document.createElement('ul');
    lista.className = 'pesquisa-select-lista';
    lista.setAttribute('role', 'listbox');
    lista.hidden = true;
    caixa.appendChild(lista);

    let itens = []; // { opcao, el } das opções visíveis
    let ativo = -1;
    const textoPesquisa = select.dataset.pesquisa || 'Pesquisar…';

    const opcaoVazia = () => [...select.options].find((o) => o.value === '');
    const selecionada = () => select.options[select.selectedIndex];

    // Mostra no campo o nome escolhido (ou o texto da opção vazia, como "Todos os professores")
    function mostrarEscolha() {
      const o = selecionada();
      entrada.value = o && o.value !== '' ? o.text.trim() : '';
      const vazia = opcaoVazia();
      entrada.placeholder = vazia ? vazia.text.trim() : textoPesquisa;
      entrada.disabled = select.disabled;
    }

    function marcar(indice) {
      if (itens[ativo]) itens[ativo].el.classList.remove('ativo');
      ativo = indice;
      const item = itens[ativo];
      if (!item) return;
      item.el.classList.add('ativo');
      item.el.scrollIntoView({ block: 'nearest' });
    }

    function desenhar(filtro) {
      const termos = normalizar(filtro).split(/\s+/).filter(Boolean);
      lista.innerHTML = '';
      itens = [];
      let total = 0;
      let grupoAtual = null;

      [...select.options].forEach((opcao) => {
        if (opcao.disabled) return;
        const nome = opcao.text.trim();
        const alvo = normalizar(nome);
        if (termos.length && (opcao.value === '' || !termos.every((t) => alvo.includes(t)))) return;
        total += 1;
        if (total > MAX_RESULTADOS) return;

        // Cabeçalho do grupo (<optgroup>), uma vez por grupo com resultados
        const grupo = opcao.parentElement.tagName === 'OPTGROUP' ? opcao.parentElement : null;
        if (grupo && grupo !== grupoAtual) {
          const cab = document.createElement('li');
          cab.className = 'pesquisa-select-grupo';
          cab.textContent = grupo.label;
          lista.appendChild(cab);
        }
        grupoAtual = grupo;

        const li = document.createElement('li');
        li.className = 'pesquisa-select-opcao';
        if (opcao.value === '') li.classList.add('vazia');
        if (opcao.selected && opcao.value !== '') li.classList.add('escolhida');
        li.setAttribute('role', 'option');
        li.textContent = nome;
        li.addEventListener('mousedown', (e) => { e.preventDefault(); escolher(opcao); });
        lista.appendChild(li);
        itens.push({ opcao, el: li });
      });

      if (!total) {
        const li = document.createElement('li');
        li.className = 'pesquisa-select-aviso';
        li.textContent = 'Nenhum resultado.';
        lista.appendChild(li);
      } else if (total > MAX_RESULTADOS) {
        const li = document.createElement('li');
        li.className = 'pesquisa-select-aviso';
        li.textContent = `Mais ${total - MAX_RESULTADOS} resultado(s): continue a escrever para filtrar.`;
        lista.appendChild(li);
      }

      ativo = -1;
      const atual = itens.findIndex((i) => i.opcao.selected && i.opcao.value !== '');
      marcar(termos.length ? 0 : Math.max(atual, 0));
    }

    function abrir() {
      if (select.disabled || !lista.hidden) return;
      lista.hidden = false;
      caixa.classList.add('aberta');
      entrada.setAttribute('aria-expanded', 'true');
      desenhar('');
      entrada.select();
    }

    function fechar() {
      lista.hidden = true;
      caixa.classList.remove('aberta');
      entrada.setAttribute('aria-expanded', 'false');
      mostrarEscolha();
    }

    function escolher(opcao) {
      const mudou = select.value !== opcao.value;
      select.value = opcao.value;
      fechar();
      if (mudou) select.dispatchEvent(new Event('change', { bubbles: true }));
    }

    entrada.addEventListener('focus', abrir);
    entrada.addEventListener('click', abrir);
    entrada.addEventListener('blur', fechar);
    entrada.addEventListener('input', () => {
      if (lista.hidden) abrir();
      desenhar(entrada.value);
    });
    entrada.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (lista.hidden) { abrir(); return; }
        if (!itens.length) return;
        const passo = e.key === 'ArrowDown' ? 1 : -1;
        marcar((ativo + passo + itens.length) % itens.length);
      } else if (e.key === 'Enter') {
        if (lista.hidden) return; // fechado: Enter submete o formulário, como num campo normal
        e.preventDefault();
        if (itens[ativo]) escolher(itens[ativo].opcao);
      } else if (e.key === 'Escape') {
        if (!lista.hidden) { e.preventDefault(); fechar(); }
      }
    });

    // Campo obrigatório por preencher: em vez do aviso no <select> escondido, mostra-o no campo de pesquisa
    select.addEventListener('invalid', (e) => {
      e.preventDefault();
      entrada.setCustomValidity('Escolha uma opção da lista.');
      entrada.reportValidity();
      entrada.focus();
    });
    entrada.addEventListener('input', () => entrada.setCustomValidity(''));
    select.addEventListener('change', () => entrada.setCustomValidity(''));
    select.addEventListener('change', () => { if (lista.hidden) mostrarEscolha(); });
    // Valor mudado por outro script (select.value = …, sem evento "change"): atualizar o campo visível
    const proto = HTMLSelectElement.prototype;
    ['value', 'selectedIndex'].forEach((prop) => {
      const d = Object.getOwnPropertyDescriptor(proto, prop);
      Object.defineProperty(select, prop, {
        configurable: true,
        get() { return d.get.call(this); },
        set(v) { d.set.call(this, v); if (lista.hidden) mostrarEscolha(); }
      });
    });
    // Opções ou estado alterados por outro script (ex: editor de horários)
    new MutationObserver(() => {
      if (lista.hidden) mostrarEscolha(); else desenhar(entrada.value);
    }).observe(select, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
    // Reposição do formulário (botão "Limpar" do tipo reset)
    if (select.form) select.form.addEventListener('reset', () => setTimeout(mostrarEscolha));

    mostrarEscolha();
  }

  document.querySelectorAll('select:not([multiple]):not([size]):not([data-sem-pesquisa])').forEach(ativar);
  window.ativarPesquisaSelect = ativar;
})();
