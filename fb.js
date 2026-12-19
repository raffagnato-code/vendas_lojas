/* =====================================================================
   VENDAS LOJAS — dados no Firebase (Firestore)
   Faz as mesmas funções que a planilha fazia (apiLoja, apiGer, ...),
   com as mesmas respostas. Assim as telas do app não mudam.
   A planilha continua como cópia de segurança e manda o e-mail das 22h30.
   ===================================================================== */
(function (raiz) {
  const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';
  const TZ = 'America/Sao_Paulo';
  const SAL = 'vendas-lojas-2026';

  /* ---------- utilidades ---------- */
  const erro = c => { throw new Error(c); };
  const pad = n => String(n).padStart(2, '0');
  const diasDe = m => new Date(+m.slice(0, 4), +m.slice(5, 7), 0).getDate();
  const dnDe = d => Number(d.replace(/-/g, ''));
  function hojeSP(agora) {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(agora || new Date());
    const g = t => p.find(x => x.type === t).value;
    return g('year') + '-' + g('month') + '-' + g('day');
  }
  function horaSP() { return new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date()); }
  function quandoSP() { return new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date()).replace(',', ''); }
  async function hash() {
    const txt = Array.prototype.slice.call(arguments).join('|') + '|' + SAL;
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(txt));
    return Array.from(new Uint8Array(b)).map(x => x.toString(16).padStart(2, '0')).join('');
  }
  const chaveLoja = (id, pin) => hash('loja', id, pin);
  const chaveGl = (id, s) => hash('gl', id, s);
  const chaveGer = s => hash('ger', 0, s);
  const aleatorio = n => { const a = new Uint8Array(n); crypto.getRandomValues(a); return Array.from(a).map(x => x.toString(16).padStart(2, '0')).join(''); };
  const pinNovo = () => String(1000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 9000)).padStart(4, '0');
  const glNovo = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
  const espera = ms => new Promise(r => setTimeout(r, ms));
  const valorOk = c => { c = Math.round(Number(c)); if (!(c >= 0 && c < 1e11)) erro('VALOR_INVALIDO'); return c; };
  function dadosOk(d) {
    if (typeof d === 'number') d = { tipo: 'fechamento', valor: d };
    d = d || {};
    const tipo = d.tipo === 'parcial' ? 'parcial' : 'fechamento';
    const o = { tipo, valor: valorOk(d.valor) };
    if (tipo === 'fechamento') {
      o.atend = Math.round(Number(d.atend)); o.qtd = Math.round(Number(d.qtd)); o.ret = Math.round(Number(d.ret) || 0);
      if (!(o.atend >= 0 && o.atend < 100000) || !(o.qtd >= 0 && o.qtd < 100000) || !(o.ret >= 0 && o.ret < 100000)) erro('NUMEROS_INVALIDOS');
    }
    return o;
  }
  const negado = e => /permission|PERMISSION_DENIED|insufficient/i.test(String((e && (e.code || e.message)) || e));

  /* ---------- a camada de dados (recebe as funções do Firestore: F) ---------- */
  function criar(F, opts) {
    opts = opts || {};
    const db = F.db, uid = () => F.uid();
    const planilha = opts.planilha || (() => Promise.reject(new Error('REDE')));
    const agoraFn = opts.agora || (() => new Date());
    const hoje = () => hojeSP(agoraFn());
    const D = (...p) => F.doc(db, ...p);

    // cache que se atualiza sozinho (onSnapshot): a atualização automática do app não gasta leituras
    const C = { pub: new Map(), lojas: new Map(), cotas: new Map(), vendas: new Map(), vv: new Map(), vend: new Map(), ant: new Map(), cfg: {}, estado: {} };
    let sess = null;        // { chave, papel, loja }
    let escuta = { chave: '', mes: '', subs: [], pronto: null };

    // avisa a tela quando chegam dados novos (espera um instante para juntar várias mudanças)
    let tAviso = null;
    function avisarMudanca() { clearTimeout(tAviso); tAviso = setTimeout(() => { try { if (typeof saida.aoMudar === 'function') saida.aoMudar(); } catch (_) {} }, 400); }
    function pararEscuta() { escuta.subs.forEach(u => { try { u(); } catch (_) {} }); escuta = { chave: '', mes: '', subs: [], pronto: null }; }

    async function abrirSessao(chave, papel, codigoErro) {
      if (sess && sess.chave === chave) return sess;
      let c;
      try { c = await F.getDoc(D('chaves', chave)); } catch (e) { erro(codigoErro); }
      if (!c.exists()) erro(codigoErro);
      const x = c.data();
      if (papel && x.papel !== papel) erro(codigoErro);
      await F.setDoc(D('sessoes', uid()), { chave, papel: x.papel, loja: Number(x.loja) || 0, em: F.agora() });
      pararEscuta();
      sess = { chave, papel: x.papel, loja: Number(x.loja) || 0 };
      return sess;
    }

    function ouvir(mes, codigoErro) {
      const k = sess.chave + '|' + mes;
      if (escuta.chave === k && escuta.pronto) return escuta.pronto;
      pararEscuta();
      escuta.chave = k; escuta.mes = mes;
      ['vendas', 'vv', 'vend', 'cotas', 'pub', 'lojas', 'ant'].forEach(n => C[n] = new Map());
      const ger = sess.papel === 'ger', L = sess.loja;
      const alvos = [];
      const col = (nome, filtros) => filtros.length ? F.query(F.collection(db, nome), ...filtros) : F.collection(db, nome);
      const porLoja = ger ? [] : [F.where('loja', '==', L)];
      alvos.push(['pub', F.collection(db, 'lojasPub')]);
      alvos.push(['cotas', F.collection(db, 'cotas')]);
      alvos.push(['vendas', col('vendas', porLoja.concat([F.where('mes', '==', mes)]))]);
      alvos.push(['vv', col('vv', porLoja.concat([F.where('mes', '==', mes)]))]);
      alvos.push(['vend', col('vendedores', porLoja)]);
      if (ger) { alvos.push(['lojas', F.collection(db, 'lojas')]); alvos.push(['cfg', D('config', 'geral')]); alvos.push(['ant', F.collection(db, 'anoAnt')]); }
      alvos.push(['estado', D('publico', 'estado')]);
      const esc = escuta;
      esc.pronto = Promise.all(alvos.map(([nome, ref]) => new Promise((ok, falha) => {
        let primeiro = true;
        const u = F.onSnapshot(ref, snap => {
          if (nome === 'cfg' || nome === 'estado') C[nome] = snap.exists() ? snap.data() : {};
          else { const m = new Map(); snap.forEach(d => m.set(d.id, d.data())); C[nome] = m; }
          if (primeiro) { primeiro = false; ok(); }
          else if (escuta === esc) avisarMudanca();   // alguém lançou ou corrigiu: avisa a tela
        }, e => {
          // o ano anterior é só um extra: se as regras ainda não liberaram, a gerência entra do mesmo jeito
          if (nome === 'ant') { C.ant = new Map(); if (primeiro) { primeiro = false; ok(); } return; }
          if (primeiro) { primeiro = false; falha(e); }
          if (escuta === esc) { escuta.pronto = null; escuta.chave = ''; }
        });
        esc.subs.push(u);
      }))).catch(e => { if (escuta === esc) pararEscuta(); sess = null; if (negado(e)) erro(codigoErro); throw new Error('REDE'); });
      return esc.pronto;
    }

    /* ---- montar as respostas no mesmo formato da planilha ---- */
    function cotaDe(id, mes) {
      let c = 0;
      Array.from(C.cotas.keys()).filter(m => m <= mes).sort().forEach(m => { const v = (C.cotas.get(m).c || {})[id]; if (v != null) c = v; });
      return c;
    }
    const vendDaLoja = id => Array.from(C.vend.values()).filter(v => v.loja === id).sort((a, b) => a.id - b.id);
    function pack(id, nome, mes, extra) {
      const o = Object.assign({ id, nome }, extra || {}, { cotas: { [mes]: cotaDe(id, mes) }, vendas: {}, parcial: {}, atend: {}, qtd: {}, ret: {}, vend: { lista: [], dias: {} } });
      C.vendas.forEach(r => {
        if (r.loja !== id || r.mes !== mes) return;
        if (r.v != null) o.vendas[r.dia] = r.v; if (r.p != null) o.parcial[r.dia] = r.p;
        if (r.a != null) o.atend[r.dia] = r.a; if (r.q != null) o.qtd[r.dia] = r.q; if (r.r != null) o.ret[r.dia] = r.r;
      });
      o.vend.lista = vendDaLoja(id).map(v => ({ id: v.id, nome: v.nome, ativo: v.ativo !== false }));
      C.vv.forEach(r => { if (r.loja === id && r.mes === mes) (o.vend.dias[r.dia] = o.vend.dias[r.dia] || {})[r.vend] = { v: r.v, a: r.a, q: r.q, r: r.r || 0 }; });
      return o;
    }
    const nomeLoja = id => { const p = C.pub.get(String(id)) || C.lojas.get(String(id)); return p ? p.nome : ''; };
    const lojaAtiva = id => { const p = C.pub.get(String(id)); return !!p && p.ativa !== false; };
    function mesLimite(mes) {
      const atual = hoje().slice(0, 7), min = C.estado.mesMin && C.estado.mesMin < atual ? C.estado.mesMin : atual;
      mes = /^\d{4}-\d{2}$/.test(String(mes || '')) ? String(mes) : atual;
      if (mes > atual) mes = atual; if (mes < min) mes = min;
      return { mes, atual, min };
    }

    /* ---- gravar ---- */
    function linhaHist(quem, lojaId, dia, antes, depois) {
      return { em: F.agora(), quando: quandoSP(), quem, loja: lojaId, nome: nomeLoja(lojaId), dia: dia || '', antes: antes == null ? null : antes, depois: depois == null ? null : depois };
    }
    // grava dentro de uma transação: lê o dia direto no servidor (não do cache) antes de gravar.
    // Assim, se dois aparelhos salvam ao mesmo tempo, o Firebase refaz a conta e ninguém some do total.
    async function tx(fn) {
      try { return await F.runTransaction(db, fn); }
      catch (e) { const m = String((e && e.message) || ''); if (/^[A-Z_]+$/.test(m)) throw e; if (negado(e)) erro('SEM_PERMISSAO'); throw new Error('REDE'); }
    }
    async function gravarVenda(lojaId, dia, dados, por, vend) {
      const id = lojaId + '_' + dia, refV = D('vendas', id);
      const idsVV = vend ? vendDaLoja(lojaId).map(x => x.id + '_' + dia) : [];
      const idHist = Date.now() + '_' + aleatorio(3);
      await tx(async t => {
        const sV = await t.get(refV);
        const sVV = await Promise.all(idsVV.map(k => t.get(D('vv', k))));
        const atual = sV.exists() ? sV.data() : {};
        let d = dados;
        if (vend) {
          // soma dos vendedores = este (valor novo) + os outros, lidos agora no servidor
          let sv = vend.reg.v, sa = vend.reg.a, sq = vend.reg.q, sr = vend.reg.r;
          sVV.forEach((s, i) => { if (idsVV[i] === vend.id || !s.exists()) return; const r = s.data(); sv += r.v || 0; sa += r.a || 0; sq += r.q || 0; sr += r.r || 0; });
          d = { tipo: 'fechamento', valor: sv, atend: sa, qtd: sq, ret: sr };
        }
        const parcial = d.tipo === 'parcial';
        const antes = parcial ? atual.p : atual.v;
        const novo = { loja: lojaId, dia, mes: dia.slice(0, 7), dn: dnDe(dia), por, em: F.agora(), quando: quandoSP(),
          v: atual.v == null ? null : atual.v, p: atual.p == null ? null : atual.p, a: atual.a == null ? null : atual.a, q: atual.q == null ? null : atual.q,
          r: atual.r == null ? null : atual.r };
        if (parcial) novo.p = d.valor; else { novo.v = d.valor; novo.a = d.atend; novo.q = d.qtd; novo.r = d.ret || 0; }
        if (vend) t.set(D('vv', vend.id), vend.reg);
        t.set(refV, novo);
        const quem = por + (parcial ? ' · parcial 17h' : ' · fechamento (' + d.atend + ' atend., ' + d.qtd + ' vendas, ' + (d.ret || 0) + ' retornos)');
        t.set(D('historico', idHist), linhaHist(quem, lojaId, dia, antes, d.valor));
      });
    }
    async function commit(b) { try { await b.commit(); } catch (e) { if (negado(e)) erro('SEM_PERMISSAO'); throw new Error('REDE'); } }
    async function gravarVend(lojaId, vid, dia, dados, por) {
      const v = C.vend.get(String(vid));
      if (!v || v.loja !== lojaId) erro('VEND_INVALIDO');
      dados = dados || {};
      const valor = valorOk(dados.valor), a = Math.round(Number(dados.atend)), q = Math.round(Number(dados.qtd)), rr = Math.round(Number(dados.ret) || 0);
      if (!(a >= 0 && a < 100000) || !(q >= 0 && q < 100000) || !(rr >= 0 && rr < 100000)) erro('NUMEROS_INVALIDOS');
      const id = v.id + '_' + dia;
      const reg = { loja: lojaId, vend: v.id, nome: v.nome, dia, mes: dia.slice(0, 7), dn: dnDe(dia), v: valor, a, q, r: rr, por, em: F.agora(), quando: quandoSP() };
      await gravarVenda(lojaId, dia, { tipo: 'fechamento' }, por + ' · ' + v.nome, { id, reg });
    }

    /* ---------------- LOJA ---------------- */
    async function apiListaLojas() {
      let s;
      try { s = await F.getDocs(F.collection(db, 'lojasPub')); } catch (e) { throw new Error('REDE'); }
      const out = []; s.forEach(d => { const x = d.data(); if (x.ativa !== false) out.push({ id: x.id, nome: x.nome }); });
      return out.sort((a, b) => a.id - b.id);
    }
    async function apiLojaEntrar(id, pin) {
      id = Number(id); pin = String(pin || '').replace(/\D/g, '');
      const k = await chaveLoja(id, pin);
      const c = await F.getDoc(D('chaves', k)).catch(() => erro('REDE'));
      if (!c.exists() || c.data().papel !== 'loja' || Number(c.data().loja) !== id) { await espera(800); erro('PIN_ERRADO'); }
      const p = await F.getDoc(D('lojasPub', String(id)));
      if (!p.exists() || p.data().ativa === false) erro('LOJA_INVALIDA');
      return { token: k, nome: p.data().nome };
    }
    async function apiLoja(token) {
      await abrirSessao(String(token || ''), 'loja', 'LINK_INVALIDO');
      const h = hoje(), mes = h.slice(0, 7);
      await ouvir(mes, 'LINK_INVALIDO');
      if (!lojaAtiva(sess.loja)) erro('LINK_INVALIDO');
      return { hoje: h, mes, mesAtual: mes, lojas: [pack(sess.loja, nomeLoja(sess.loja), mes)] };
    }
    async function apiLojaLancar(token, dia, dados) {
      await apiLoja(token);
      dia = String(dia);
      if (dia !== hoje()) erro('DIA_INVALIDO');
      dados = dadosOk(dados);
      if (dados.tipo === 'fechamento') {
        if (vendDaLoja(sess.loja).some(v => v.ativo !== false)) erro('USE_VENDEDORES');
        const r = C.vendas.get(sess.loja + '_' + dia);
        if (!r || r.p == null) erro('SEM_PARCIAL');
      }
      await gravarVenda(sess.loja, dia, dados, 'Loja');
      return apiLoja(token);
    }
    async function apiLojaVend(token, vid, dia, dados) {
      await apiLoja(token);
      dia = String(dia);
      if (dia !== hoje()) erro('DIA_INVALIDO');
      const r = C.vendas.get(sess.loja + '_' + dia);
      if (!r || r.p == null) erro('SEM_PARCIAL');
      await gravarVend(sess.loja, Number(vid), dia, dados, 'Loja');
      return apiLoja(token);
    }

    /* ---------------- GERENTE DA LOJA ---------------- */
    async function apiGlEntrar(id, senha) {
      id = Number(id); senha = String(senha || '').replace(/\D/g, '');
      const k = await chaveGl(id, senha);
      const c = await F.getDoc(D('chaves', k)).catch(() => erro('REDE'));
      if (!c.exists() || c.data().papel !== 'gl' || Number(c.data().loja) !== id) { await espera(800); erro('SENHA_GL'); }
      const p = await F.getDoc(D('lojasPub', String(id)));
      if (!p.exists() || p.data().ativa === false) erro('LOJA_INVALIDA');
      return { token: k, nome: p.data().nome };
    }
    async function apiGl(token, mes) {
      await abrirSessao(String(token || ''), 'gl', 'GL_INVALIDO');
      await ouvir(hoje().slice(0, 7), 'GL_INVALIDO');   // para saber o mês mínimo
      const lim = mesLimite(mes);
      await ouvir(lim.mes, 'GL_INVALIDO');
      if (!lojaAtiva(sess.loja)) erro('GL_INVALIDO');
      return { hoje: hoje(), mes: lim.mes, mesAtual: lim.atual, mesMin: lim.min, lojas: [pack(sess.loja, nomeLoja(sess.loja), lim.mes, { ativa: true })], agora: horaSP() };
    }
    async function apiGlLancar(token, dia, dados, mes) {
      await apiGl(token, mes);
      dia = String(dia);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dia) || dia > hoje()) erro('DIA_INVALIDO');
      await gravarVenda(sess.loja, dia, dadosOk(dados), 'Gerente da loja');
      return apiGl(token, mes);
    }
    async function apiGlVend(token, vid, dia, dados, mes) {
      await apiGl(token, mes);
      dia = String(dia);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dia) || dia > hoje()) erro('DIA_INVALIDO');
      if (dia.slice(0, 7) !== escuta.mes) await ouvir(dia.slice(0, 7), 'GL_INVALIDO');
      await gravarVend(sess.loja, Number(vid), dia, dados, 'Gerente da loja');
      return apiGl(token, mes);
    }
    async function apiGlEquipe(token, acao, vid, nome, mes) { await apiGl(token, mes); await equipe(sess.loja, acao, vid, nome); return apiGl(token, mes); }

    /* ---------------- EQUIPE ---------------- */
    async function equipe(lojaId, acao, vid, nome) {
      nome = String(nome || '').trim().replace(/\s+/g, ' ').slice(0, 40);
      const mesmos = vendDaLoja(lojaId);
      if (acao === 'add' || acao === 'nome') {
        if (!nome) erro('NOME_VAZIO');
        if (mesmos.some(v => v.nome.toLowerCase() === nome.toLowerCase() && v.id !== Number(vid))) erro('VEND_NOME_REPETIDO');
      }
      const b = F.batch(db);
      if (acao === 'add') {
        const id = Date.now();
        b.set(D('vendedores', String(id)), { id, loja: lojaId, nome, ativo: true });
        return commit(b);
      }
      const v = mesmos.find(x => x.id === Number(vid));
      if (!v) erro('VEND_INVALIDO');
      const ref = D('vendedores', String(v.id));
      if (acao === 'nome') b.set(ref, Object.assign({}, v, { nome }));
      else if (acao === 'desativar') b.set(ref, Object.assign({}, v, { ativo: false }));
      else if (acao === 'ativar') b.set(ref, Object.assign({}, v, { ativo: true }));
      else if (acao === 'excluir') {
        const s = await F.getDocs(F.query(F.collection(db, 'vv'), F.where('loja', '==', lojaId), F.where('vend', '==', v.id), F.limit(1))).catch(() => erro('REDE'));
        if (!s.empty) erro('VEND_COM_VENDAS');
        b.delete(ref);
      } else erro('ACAO_INVALIDA');
      return commit(b);
    }

    /* ---------------- GERÊNCIA ---------------- */
    async function entrarGer(senha) {
      const k = await chaveGer(String(senha || ''));
      if (!sess || sess.chave !== k) {
        try { await abrirSessao(k, 'ger', 'SENHA'); } catch (e) { if (e.message === 'SENHA') await espera(800); throw e; }
      }
    }
    async function apiGer(senha, mes) {
      await entrarGer(senha);
      await ouvir(escuta.mes || hoje().slice(0, 7), 'SENHA');
      const lim = mesLimite(mes);
      await ouvir(lim.mes, 'SENHA');
      const ls = Array.from(C.lojas.values()).sort((a, b) => a.id - b.id);
      return {
        hoje: hoje(), mes: lim.mes, mesAtual: lim.atual, mesMin: lim.min,
        lojas: ls.map(l => pack(l.id, l.nome, lim.mes, { codigo: '', pin: l.pin || '', senhaGl: l.senhaGl || '', ativa: l.ativa !== false })),
        email: C.cfg.email || '', senhaPadrao: !!C.cfg.senhaPadrao, agora: horaSP(),
        ant: (() => { const o = {}; C.ant.forEach((d, m) => { o[m] = d.l || {}; }); return o; })()
      };
    }
    const lojaG = id => { const l = C.lojas.get(String(Number(id))); if (!l) erro('LOJA_INVALIDA'); return l; };
    async function apiGerLancar(senha, lojaId, dia, dados, mes) {
      await apiGer(senha, mes);
      dia = String(dia);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dia) || dia > hoje()) erro('DIA_INVALIDO');
      lojaG(lojaId);
      if (dia.slice(0, 7) !== escuta.mes) await ouvir(dia.slice(0, 7), 'SENHA');
      await gravarVenda(Number(lojaId), dia, dadosOk(dados), 'Gerência');
      return apiGer(senha, mes);
    }
    async function apiGerVend(senha, lojaId, vid, dia, dados, mes) {
      await apiGer(senha, mes);
      dia = String(dia);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dia) || dia > hoje()) erro('DIA_INVALIDO');
      if (dia.slice(0, 7) !== escuta.mes) await ouvir(dia.slice(0, 7), 'SENHA');
      await gravarVend(Number(lojaId), Number(vid), dia, dados, 'Gerência');
      return apiGer(senha, mes);
    }
    async function apiGerEquipe(senha, lojaId, acao, vid, nome, mes) { await apiGer(senha, mes); lojaG(lojaId); await equipe(Number(lojaId), acao, vid, nome); return apiGer(senha, mes); }
    async function apiGerSalvar(senha, mes, itens) {
      await apiGer(senha, mes);
      mes = String(mes);
      if (!/^\d{4}-\d{2}$/.test(mes)) erro('MES_INVALIDO');
      const b = F.batch(db), novas = Object.assign({}, (C.cotas.get(mes) || {}).c || {});
      let mudouCota = false;
      (itens || []).forEach(it => {
        const id = Number(it.id), l = C.lojas.get(String(id)); if (!l) return;
        const nome = String(it.nome || '').trim().slice(0, 60), cota = Math.round(Number(it.cota));
        if (nome && nome !== l.nome) { b.set(D('lojas', String(id)), Object.assign({}, l, { nome })); b.set(D('lojasPub', String(id)), { id, nome, ativa: l.ativa !== false }); }
        if (cota >= 0) { novas[id] = cota; mudouCota = true; }
      });
      if (mudouCota) b.set(D('cotas', mes), { mes, c: novas });
      await commit(b);
      return apiGer(senha, mes);
    }
    async function apiGerCotas(senha, mes) {
      await apiGer(senha, '');
      mes = String(mes);
      if (!/^\d{4}-\d{2}$/.test(mes)) erro('MES_INVALIDO');
      const o = {};
      C.lojas.forEach(l => { const ms = Array.from(C.cotas.keys()).filter(m => m <= mes).sort(); let v = null; ms.forEach(m => { const x = (C.cotas.get(m).c || {})[l.id]; if (x != null) v = x; }); if (v != null) o[l.id] = v; });
      return { mes, cotas: o };
    }
    async function apiGerAddLoja(senha, nome, cents, mes) {
      await apiGer(senha, mes);
      nome = String(nome || '').trim().slice(0, 60);
      if (!nome) erro('NOME_VAZIO');
      const id = Array.from(C.lojas.values()).reduce((m, l) => Math.max(m, l.id), 0) + 1;
      const pin = pinNovo(), gl = glNovo(), kl = await chaveLoja(id, pin), kg = await chaveGl(id, gl);
      const b = F.batch(db);
      b.set(D('lojas', String(id)), { id, nome, ativa: true, pin, senhaGl: gl, chaves: { loja: [kl], gl: [kg] } });
      b.set(D('lojasPub', String(id)), { id, nome, ativa: true });
      b.set(D('chaves', kl), { papel: 'loja', loja: id });
      b.set(D('chaves', kg), { papel: 'gl', loja: id });
      await commit(b);
      await espera(0);
      const c = Math.round(Number(cents));
      if (c > 0) return apiGerSalvar(senha, String(mes), [{ id, nome, cota: c }]);
      return apiGer(senha, mes);
    }
    // vendas e cota do ano anterior (só a gerência): um documento por mês, com os números de cada loja
    async function apiGerAnoAnt(senha, mesA, itens, mes) {
      await apiGer(senha, mes);
      mesA = String(mesA);
      if (!/^\d{4}-\d{2}$/.test(mesA) || mesA >= hoje().slice(0, 7)) erro('MES_INVALIDO');
      const l = Object.assign({}, (C.ant.get(mesA) || {}).l || {});
      const n = x => (x === '' || x == null) ? null : Math.round(Number(x));
      (itens || []).forEach(it => {
        const id = Number(it.id); if (!C.lojas.get(String(id))) return;
        const c = Math.round(Number(it.c) || 0), v = Math.round(Number(it.v) || 0);
        if (!(c >= 0 && c < 1e11) || !(v >= 0 && v < 1e11)) erro('VALOR_INVALIDO');
        const a = n(it.a), q = n(it.q), r = n(it.r);
        [a, q, r].forEach(x => { if (x != null && !(x >= 0 && x < 1000000)) erro('NUMEROS_INVALIDOS'); });
        if (c || v || a != null || q != null || r != null) l[id] = { c, v, a, q, r }; else delete l[id];
      });
      const b = F.batch(db);
      b.set(D('anoAnt', mesA), { mes: mesA, l, em: F.agora() });
      await commit(b);
      C.ant.set(mesA, { mes: mesA, l });   // a tela já mostra o que foi salvo, sem esperar o aviso do servidor
      return apiGer(senha, mes);
    }
    async function apiGerAtivar(senha, lojaId, ativa, mes) {
      await apiGer(senha, mes);
      const l = lojaG(lojaId), b = F.batch(db);
      b.set(D('lojas', String(l.id)), Object.assign({}, l, { ativa: !!ativa }));
      b.set(D('lojasPub', String(l.id)), { id: l.id, nome: l.nome, ativa: !!ativa });
      await commit(b);
      return apiGer(senha, mes);
    }
    async function apiGerApagarVenda(senha, lojaId, dia, mes) {
      await apiGer(senha, mes);
      lojaId = Number(lojaId); dia = String(dia);
      if (dia.slice(0, 7) !== escuta.mes) await ouvir(dia.slice(0, 7), 'SENHA');
      const r = C.vendas.get(lojaId + '_' + dia), b = F.batch(db);
      b.delete(D('vendas', lojaId + '_' + dia));
      C.vv.forEach((x, k) => { if (x.loja === lojaId && x.dia === dia) b.delete(D('vv', k)); });
      b.set(D('historico', Date.now() + '_' + aleatorio(3)), linhaHist('Gerência (apagou)', lojaId, dia, r ? r.v : null, null));
      await commit(b);
      return apiGer(senha, mes);
    }
    async function apagarTudo(colecao, lojaId) {
      const s = await F.getDocs(F.query(F.collection(db, colecao), F.where('loja', '==', lojaId))).catch(() => erro('REDE'));
      const ids = []; s.forEach(d => ids.push(d.id));
      for (let i = 0; i < ids.length; i += 400) { const b = F.batch(db); ids.slice(i, i + 400).forEach(id => b.delete(D(colecao, id))); await commit(b); }
      return ids.length;
    }
    async function apiGerExcluirLoja(senha, lojaId, mes) {
      await apiGer(senha, mes);
      const l = lojaG(lojaId), id = l.id;
      const n = await apagarTudo('vendas', id);
      await apagarTudo('vv', id);
      await apagarTudo('vendedores', id);
      const b = F.batch(db);
      C.cotas.forEach((x, m) => { if (x.c && x.c[id] != null) { const c = Object.assign({}, x.c); delete c[id]; b.set(D('cotas', m), { mes: m, c }); } });
      ((l.chaves || {}).loja || []).concat((l.chaves || {}).gl || []).forEach(k => b.delete(D('chaves', k)));
      b.delete(D('lojas', String(id)));
      b.delete(D('lojasPub', String(id)));
      b.set(D('historico', Date.now() + '_' + aleatorio(3)), linhaHist('Gerência (excluiu a loja e ' + n + ' vendas)', id, '', null, null));
      await commit(b);
      return apiGer(senha, mes);
    }
    async function trocarChave(l, tipo, nova) {
      const k = tipo === 'loja' ? await chaveLoja(l.id, nova) : await chaveGl(l.id, nova);
      const velhas = ((l.chaves || {})[tipo] || []).filter(x => x !== k);
      const b = F.batch(db);
      b.set(D('chaves', k), { papel: tipo, loja: l.id });
      velhas.forEach(x => b.delete(D('chaves', x)));
      const chaves = Object.assign({ loja: [], gl: [] }, l.chaves || {}, { [tipo]: [k] });
      b.set(D('lojas', String(l.id)), Object.assign({}, l, tipo === 'loja' ? { pin: nova } : { senhaGl: nova }, { chaves }));
      await commit(b);
    }
    async function apiGerSenhaLoja(senha, lojaId, pin, mes) {
      await apiGer(senha, mes);
      pin = String(pin || '').replace(/\D/g, '');
      if (pin && pin.length !== 4) erro('PIN_FORMATO');
      await trocarChave(lojaG(lojaId), 'loja', pin || pinNovo());
      return apiGer(senha, mes);
    }
    async function apiGerSenhaGl(senha, lojaId, nova, mes) {
      await apiGer(senha, mes);
      nova = String(nova || '').replace(/\D/g, '');
      if (nova && nova.length !== 6) erro('SENHA_GL_FORMATO');
      await trocarChave(lojaG(lojaId), 'gl', nova || glNovo());
      return apiGer(senha, mes);
    }
    async function apiGerAjustes(senha, email, nova) {
      await apiGer(senha, '');
      email = String(email || '').trim();
      if (email) {
        const lista = email.split(/[;,\s]+/).filter(Boolean);
        if (!lista.length || lista.some(e => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) erro('EMAIL_INVALIDO');
        const b = F.batch(db); b.set(D('config', 'geral'), Object.assign({}, C.cfg, { email: lista.join('; ') })); await commit(b);
      }
      nova = String(nova || '');
      if (nova) {
        if (nova.length < 8) erro('SENHA_CURTA');
        const kNova = await chaveGer(nova), kVelha = sess.chave;
        if (kNova !== kVelha) {
          let b = F.batch(db);
          b.set(D('chaves', kNova), { papel: 'ger', loja: 0 });
          b.set(D('config', 'geral'), Object.assign({}, C.cfg, { chaveGer: kNova, senhaPadrao: nova === '1234' }));
          await commit(b);
          await F.setDoc(D('sessoes', uid()), { chave: kNova, papel: 'ger', loja: 0, em: F.agora() });
          sess = { chave: kNova, papel: 'ger', loja: 0 }; escuta.chave = kNova + '|' + escuta.mes;
          b = F.batch(db); b.delete(D('chaves', kVelha)); await commit(b);
        }
      }
      // a planilha guarda uma cópia (e-mail das 22h30 e senha do botão de teste)
      planilha('apiGerAjustes', [senha, email, nova]).catch(() => {});
      return true;
    }
    async function apiGerTesteResumo(senha) {
      await apiGer(senha, '');
      return planilha('apiGerTesteResumo', [senha]);
    }

    /* ---------------- MUDANÇA DA PLANILHA PARA O FIREBASE (uma vez só) ---------------- */
    async function migrar(senha, cfgFirebase, aviso) {
      aviso = aviso || (() => {});
      aviso('Lendo a planilha…');
      const x = await planilha('apiGerExportar', [senha]);
      const est = await F.getDoc(D('publico', 'estado')).catch(() => erro('REDE'));
      if (est.exists() && est.data().migrado) erro('JA_MIGRADO');
      const kGer = await chaveGer(senha), robo = aleatorio(20);
      aviso('Preparando o Firebase…');
      sess = null; pararEscuta();
      // se uma tentativa anterior parou no meio, a chave da gerência já existe: só continua
      let jaTem = true;
      try { await abrirSessao(kGer, 'ger', 'SENHA'); } catch (_) { jaTem = false; }
      if (!jaTem) {
        const b = F.batch(db);
        b.set(D('config', 'geral'), { email: x.email || '', senhaPadrao: x.senha === '1234', chaveGer: kGer, criado: F.agora() });
        b.set(D('chaves', kGer), { papel: 'ger', loja: 0 });
        try { await b.commit(); } catch (e) { erro(negado(e) ? 'FIREBASE_OCUPADO' : 'REDE'); }
        await abrirSessao(kGer, 'ger', 'SENHA');
      }
      const ops = [];
      ops.push(b => b.set(D('chaves', robo), { papel: 'ger', loja: 0, robo: true }));
      for (const l of x.lojas) {
        const kl = await chaveLoja(l.id, l.pin), kg = await chaveGl(l.id, l.senhaGl);
        const cl = [kl].concat(l.codigo ? [l.codigo] : []), cg = [kg].concat(l.codigoGl ? [l.codigoGl] : []);
        ops.push(b => b.set(D('lojas', String(l.id)), { id: l.id, nome: l.nome, ativa: l.ativa, pin: l.pin, senhaGl: l.senhaGl, chaves: { loja: cl, gl: cg } }));
        ops.push(b => b.set(D('lojasPub', String(l.id)), { id: l.id, nome: l.nome, ativa: l.ativa }));
        cl.forEach(k => ops.push(b => b.set(D('chaves', k), { papel: 'loja', loja: l.id })));
        cg.forEach(k => ops.push(b => b.set(D('chaves', k), { papel: 'gl', loja: l.id })));
      }
      const porMes = {};
      x.cotas.forEach(([m, id, c]) => { (porMes[m] = porMes[m] || {})[id] = c; });
      Object.keys(porMes).forEach(m => ops.push(b => b.set(D('cotas', m), { mes: m, c: porMes[m] })));
      let mesMin = hojeSP().slice(0, 7);
      x.vendas.forEach(r => {
        if (r.dia.slice(0, 7) < mesMin) mesMin = r.dia.slice(0, 7);
        ops.push(b => b.set(D('vendas', r.loja + '_' + r.dia), { loja: r.loja, dia: r.dia, mes: r.dia.slice(0, 7), dn: dnDe(r.dia), v: r.v, p: r.p, a: r.a, q: r.q, por: r.por || 'Planilha', quando: r.quando || '', em: F.agora() }));
      });
      x.vendedores.forEach(v => ops.push(b => b.set(D('vendedores', String(v.id)), { id: v.id, loja: v.loja, nome: v.nome, ativo: v.ativo })));
      x.vv.forEach(r => ops.push(b => b.set(D('vv', r.vend + '_' + r.dia), { loja: r.loja, vend: r.vend, nome: r.nome, dia: r.dia, mes: r.dia.slice(0, 7), dn: dnDe(r.dia), v: r.v, a: r.a, q: r.q, por: r.por || 'Planilha', quando: r.quando || '', em: F.agora() })));
      for (let i = 0; i < ops.length; i += 400) {
        aviso('Copiando os dados… ' + Math.min(100, Math.round((i + 400) / ops.length * 100)) + '%');
        const b = F.batch(db); ops.slice(i, i + 400).forEach(op => op(b)); await commit(b);
      }
      aviso('Ligando a cópia de segurança na planilha…');
      await planilha('apiGerLigarFirebase', [senha, cfgFirebase.apiKey, cfgFirebase.projectId, robo]);
      const b = F.batch(db);
      b.set(D('publico', 'estado'), { migrado: true, mesMin, em: F.agora() });
      await commit(b);
      return { lojas: x.lojas.length, vendas: x.vendas.length, vendedores: x.vendedores.length };
    }

    const saida = {
      api: { apiListaLojas, apiLojaEntrar, apiLoja, apiLojaLancar, apiLojaVend, apiGlEntrar, apiGl, apiGlLancar, apiGlVend, apiGlEquipe,
        apiGer, apiGerLancar, apiGerVend, apiGerEquipe, apiGerSalvar, apiGerCotas, apiGerAnoAnt, apiGerAddLoja, apiGerAtivar, apiGerApagarVenda,
        apiGerExcluirLoja, apiGerSenhaLoja, apiGerSenhaGl, apiGerAjustes, apiGerTesteResumo },
      migrar, aoMudar: null, _C: C, _sess: () => sess
    };
    return saida;
  }

  /* ---------- ligar o Firebase de verdade (SDK do Google) ---------- */
  async function iniciar(cfg, planilha) {
    const [appM, authM, fsM] = await Promise.all([
      import(SDK + 'firebase-app.js'), import(SDK + 'firebase-auth.js'), import(SDK + 'firebase-firestore.js')
    ]);
    const app = appM.initializeApp(cfg);
    let db;
    try { db = fsM.initializeFirestore(app, { localCache: fsM.persistentLocalCache({ tabManager: fsM.persistentMultipleTabManager() }) }); }
    catch (_) { db = fsM.getFirestore(app); }
    const auth = authM.getAuth(app);
    if (!auth.currentUser) await authM.signInAnonymously(auth);
    await new Promise(r => { const u = authM.onAuthStateChanged(auth, x => { if (x) { u(); r(); } }); });
    const F = {
      db, uid: () => auth.currentUser.uid, doc: fsM.doc, getDoc: fsM.getDoc, getDocs: fsM.getDocs, setDoc: fsM.setDoc,
      collection: fsM.collection, query: fsM.query, where: fsM.where, limit: fsM.limit, onSnapshot: fsM.onSnapshot,
      batch: fsM.writeBatch, runTransaction: fsM.runTransaction, agora: fsM.serverTimestamp
    };
    let migrado = false;
    try { const e = await fsM.getDoc(fsM.doc(db, 'publico', 'estado')); migrado = e.exists() && !!e.data().migrado; }
    catch (_) { try { const e = await fsM.getDocFromCache(fsM.doc(db, 'publico', 'estado')); migrado = e.exists() && !!e.data().migrado; } catch (__) {} }
    const x = criar(F, { planilha });
    x.migrado = migrado;
    return x;
  }

  raiz.VL_FB = { criar, iniciar, hojeSP, hash };
})(typeof window !== 'undefined' ? window : globalThis);
