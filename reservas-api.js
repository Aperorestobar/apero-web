/* =====================================================================
   APERO · Motor de reservas (lo usan la página y el Libro de reservas)
   ---------------------------------------------------------------------
   - Si RESERVAS_URL tiene la dirección del script de Google, todo se
     guarda en la planilla "Reservas Apero" (ver backend/INSTALAR.md).
   - Si está vacío, funciona en MODO DEMOSTRACIÓN: las reservas se
     guardan solo en este navegador (sirve para probar).
   ===================================================================== */
(function () {
  "use strict";

  // 👉 Pega aquí la URL del script de reservas cuando esté publicado:
  const RESERVAS_URL = "https://script.google.com/macros/s/AKfycbzH6Qwv39p_mqvF_NO1uSkGaJzLeazCMqZ028hycoedU4EQqUFMWm53WLt0VLI9TKw/exec";

  // Reglas por defecto (en producción vienen de la hoja "Config")
  const CONFIG_BASE = {
    horario: { 0: ["12:00", "18:00"], 1: ["12:00", "23:00"], 2: ["12:00", "23:00"], 3: ["12:00", "01:30"],
               4: ["12:00", "03:00"], 5: ["12:00", "03:00"], 6: ["12:00", "02:00"] },
    ultima: "19:00",          // última hora para reservar
    intervalo: 30,            // minutos entre horarios
    duracion: 120,            // minutos que se ocupa una mesa
    max_personas: 10,         // más que esto = cotizar evento
    anticipacion: 60,         // minutos mínimos de anticipación
    dias_max: 60,             // hasta cuántos días adelante se puede reservar
    capacidad: { terraza: 40, salon: 40 }, // personas sentadas a la vez por sector
    tolerancia: 15            // minutos de espera antes de liberar la mesa
  };

  const ESTADOS_ACTIVOS = ["confirmada", "sentada"];
  const DEMO_PIN = "1234";
  const K_RES = "apero_demo_reservas", K_BLQ = "apero_demo_bloqueos", K_MES = "apero_demo_mesas";

  /* ---------------- utilidades ---------------- */
  const toMin = s => { const [h, m] = String(s).split(":").map(Number); return h * 60 + (m || 0); };
  const toHora = m => String(Math.floor(m / 60) % 24).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
  function ahoraChile() {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago", year: "numeric",
      month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date()).map(x => [x.type, x.value]));
    return { iso: `${p.year}-${p.month}-${p.day}`, min: +p.hour * 60 + +p.minute };
  }
  const diaSemana = iso => new Date(iso + "T12:00:00").getDay();
  function sumarDias(iso, n) { const d = new Date(iso + "T12:00:00"); d.setDate(d.getDate() + n);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  function codigoNuevo() { const a = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; let s = "AP-";
    for (let i = 0; i < 5; i++) s += a[Math.floor(Math.random() * a.length)]; return s; }
  const soloDigitos = s => String(s || "").replace(/\D/g, "");

  /* ---------------- lógica de disponibilidad (idéntica en el script de Google) ---------------- */
  function horariosDelDia(cfg, fecha) {
    const h = cfg.horario[diaSemana(fecha)]; if (!h) return [];
    let a = toMin(h[0]), b = toMin(h[1]); if (b <= a) b += 1440;
    const fin = Math.min(b - 60, toMin(cfg.ultima)), out = [];
    for (let m = a; m <= fin; m += cfg.intervalo) out.push(m);
    return out;
  }
  function bloqueado(bloqueos, fecha, m, zona) {
    return bloqueos.some(b => b.fecha === fecha && m >= toMin(b.desde) && m < toMin(b.hasta) && (!b.zona || b.zona === zona));
  }
  function ocupacion(reservas, fecha, m, zona, cfg, ignorar) {
    return reservas.filter(r => r.fecha === fecha && r.zona === zona && ESTADOS_ACTIVOS.includes(r.estado) && r.codigo !== ignorar
      && Math.abs(toMin(r.hora) - m) < cfg.duracion).reduce((s, r) => s + Number(r.personas), 0);
  }
  /** Devuelve [{hora, terraza, salon}] con los asientos libres de cada sector */
  function calcularDisponibilidad(cfg, reservas, bloqueos, fecha, ahora) {
    const hoy = ahora.iso;
    if (fecha < hoy || fecha > sumarDias(hoy, cfg.dias_max)) return [];
    return horariosDelDia(cfg, fecha)
      .filter(m => fecha !== hoy || m >= ahora.min + cfg.anticipacion)
      .map(m => {
        const o = { hora: toHora(m) };
        for (const z of Object.keys(cfg.capacidad))
          o[z] = bloqueado(bloqueos, fecha, m, z) ? 0 : Math.max(0, cfg.capacidad[z] - ocupacion(reservas, fecha, m, z, cfg));
        return o;
      });
  }
  /** Elige el sector: el pedido, o el que tenga más espacio si no hay preferencia */
  function elegirZona(slot, personas, pref) {
    if (!slot) return "";
    if (pref) return slot[pref] >= personas ? pref : "";
    const zs = ["terraza", "salon"].filter(z => slot[z] >= personas).sort((a, b) => slot[b] - slot[a]);
    return zs[0] || "";
  }
  function validarDatos(d, cfg) {
    if (!d.nombre || String(d.nombre).trim().length < 2) return "nombre";
    if (soloDigitos(d.telefono).length < 8) return "telefono";
    if (d.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) return "email";
    const p = Number(d.personas); if (!(p >= 1 && p <= cfg.max_personas)) return "personas";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.fecha) || !/^\d{2}:\d{2}$/.test(d.hora)) return "fecha";
    return "";
  }

  /* ---------------- MESAS (idéntico al script de Google) ---------------- */
  // [número, sector, mín, máx, x, y, ancho, alto] — plano de Apero
  const MESAS_BASE = [
    ["103","salon",1,2,150,44,56,56],["101","salon",3,4,80,97,56,56],["102","salon",1,2,150,122,56,56],["100","salon",6,8,94,205,90,60],
    ["27","salon",3,4,257,100,56,56],["26","salon",3,4,257,195,56,56],["24","salon",3,4,257,280,56,56],["22","salon",3,4,257,365,56,56],["20","salon",3,4,257,449,56,56],
    ["15","salon",4,5,352,101,56,56],["25","salon",3,4,352,196,56,56],["23","salon",3,4,352,286,56,56],["21","salon",3,4,352,376,56,56],
    ["14","salon",1,2,437,118,56,56],["13","salon",1,2,437,213,56,56],["12","salon",1,2,437,308,56,56],["11","salon",3,4,437,421,56,56],["10","salon",3,4,437,522,56,56],
    ["57","terraza",5,6,87,52,90,56],
    ["55","terraza",3,4,15,153,56,56],["54M","terraza",1,2,93,153,56,56],["54","terraza",1,2,177,153,56,56],
    ["53","terraza",3,4,15,238,56,56],["52M","terraza",1,2,93,238,56,56],["52","terraza",1,2,177,243,56,56],
    ["51","terraza",3,4,15,333,56,56],["50M","terraza",3,4,93,333,56,56],["50","terraza",1,2,177,333,56,56],
    ["43","terraza",5,6,334,75,90,56],["33","terraza",5,6,469,75,90,56],
    ["42","terraza",1,2,323,165,56,56],["32M","terraza",1,2,407,165,56,56],["32","terraza",3,4,491,165,56,56],
    ["41","terraza",1,2,323,254,56,56],["31M","terraza",1,2,407,254,56,56],["31","terraza",3,4,491,254,56,56],
    ["40","terraza",5,6,334,344,90,56],["30","terraza",3,4,480,344,56,56]
  ].map(([id, zona, min, max, x, y, w, h]) => ({ id, zona, min, max, x, y, w, h }));
  function mesasOcupadas(reservas, r, cfg) {
    const out = {}, m = toMin(r.hora);
    reservas.forEach(o => {
      if (o.codigo === r.codigo || o.fecha !== r.fecha || !ESTADOS_ACTIVOS.includes(o.estado) || !o.mesas) return;
      if (Math.abs(toMin(o.hora) - m) < cfg.duracion) String(o.mesas).split(",").forEach(id => { if (id.trim()) out[id.trim()] = o.codigo; });
    });
    return out;
  }
  function sonVecinas(a, b) {
    const gx = Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w), gy = Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h);
    return (gx < 0 && gy <= 48) || (gy < 0 && gx <= 48);
  }
  function asignarMesas(r, reservas, mesas, cfg) {
    const p = Number(r.personas), ocup = mesasOcupadas(reservas, r, cfg);
    const libres = mesas.filter(t => t.zona === r.zona && !ocup[t.id]);
    let mejor = null;
    libres.forEach(t => { if (t.max < p) return; const s = (t.max - p) + (p < t.min ? 6 : 0); if (!mejor || s < mejor.s) mejor = { s, ids: [t.id] }; });
    if (mejor) return mejor.ids.join(",");
    libres.forEach(sem => {
      const grupo = [sem]; let cap = sem.max;
      while (cap < p && grupo.length < 6) {
        const cand = libres.filter(t => !grupo.includes(t) && grupo.some(g => sonVecinas(g, t))).sort((a, b) => b.max - a.max);
        if (!cand.length) break; grupo.push(cand[0]); cap += cand[0].max;
      }
      if (cap >= p) { const s = grupo.length * 100 + (cap - p); if (!mejor || s < mejor.s) mejor = { s, ids: grupo.map(t => t.id) }; }
    });
    return mejor ? mejor.ids.join(",") : "";
  }

  /* ---------------- MODO DEMOSTRACIÓN (localStorage) ---------------- */
  const leer = k => { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch (e) { return null; } };
  const guardar = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
  function demoReservas() {
    let r = leer(K_RES);
    if (!r) { // ejemplos para que el libro no parta vacío
      const hoy = ahoraChile().iso, man = sumarDias(hoy, 1), ts = new Date().toISOString();
      const ej = (fecha, hora, personas, zona, nombre, tel, ocasion, notas, estado, origen) =>
        ({ codigo: codigoNuevo(), creada: ts, fecha, hora, personas, zona, nombre, telefono: tel, email: "", ocasion, notas, estado, origen, idioma: "es" });
      r = [
        ej(hoy, "13:00", 4, "terraza", "Camila Rojas (ejemplo)", "+56911112222", "Cumpleaños", "Traen torta", "confirmada", "web"),
        ej(hoy, "13:30", 2, "salon", "Diego Muñoz (ejemplo)", "+56933334444", "", "", "confirmada", "telefono"),
        ej(hoy, "14:00", 6, "terraza", "Almuerzo de oficina (ejemplo)", "+56955556666", "Negocios", "Necesitan factura", "confirmada", "web"),
        ej(hoy, "18:30", 3, "salon", "John Smith (ejemplo)", "+14155550100", "", "Vegetarian option", "confirmada", "web"),
        ej(man, "13:00", 8, "terraza", "Fernanda Soto (ejemplo)", "+56977778888", "Aniversario", "", "confirmada", "whatsapp")
      ];
      // correos de ejemplo: Camila ya confirmó desde el mail, John aún no
      Object.assign(r[0], { email: "camila@ejemplo.cl", aviso_enviado: ts, cliente_confirmo: ts });
      Object.assign(r[3], { email: "john@example.com", aviso_enviado: ts, idioma: "en" });
      guardar(K_RES, r);
    }
    return r;
  }
  const demoBloqueos = () => leer(K_BLQ) || [];
  const demoMesas = () => leer(K_MES) || MESAS_BASE;
  const demoPin = pin => String(pin) === DEMO_PIN;
  const espera = ms => new Promise(r => setTimeout(r, ms));

  const demo = {
    async config() { return { ok: true, config: CONFIG_BASE, demo: true }; },
    async disponibilidad(fecha) { await espera(250);
      return { ok: true, slots: calcularDisponibilidad(CONFIG_BASE, demoReservas(), demoBloqueos(), fecha, ahoraChile()) }; },
    async reservar(d, opciones) {
      await espera(500); opciones = opciones || {};
      const cfg = Object.assign({}, CONFIG_BASE, opciones.admin ? { max_personas: 60 } : {});
      const err = validarDatos(d, cfg); if (err) return { ok: false, error: err };
      const rs = demoReservas(), bl = demoBloqueos();
      let zona = d.zona || "";
      if (!opciones.forzar) {
        const slot = calcularDisponibilidad(cfg, rs, bl, d.fecha, opciones.admin ? { iso: "0000-00-00", min: 0 } : ahoraChile()).find(s => s.hora === d.hora);
        zona = elegirZona(slot, Number(d.personas), d.zona || "");
        if (!zona) return { ok: false, error: "lleno" };
      } else if (!zona) zona = "salon";
      const r = { codigo: codigoNuevo(), creada: new Date().toISOString(), fecha: d.fecha, hora: d.hora, personas: Number(d.personas), zona,
        nombre: String(d.nombre).trim(), telefono: String(d.telefono).trim(), email: (d.email || "").trim(), ocasion: d.ocasion || "",
        notas: (d.notas || "").trim(), estado: "confirmada", origen: d.origen || "web", idioma: d.idioma || "es", mesas: "" };
      const delDia = rs.filter(x => x.fecha === r.fecha), ms = demoMesas();
      r.mesas = asignarMesas(r, delDia, ms, cfg);
      if (!r.mesas && !d.zona) { const otra = zona === "salon" ? "terraza" : "salon", alt = asignarMesas({ ...r, zona: otra }, delDia, ms, cfg); if (alt) { r.zona = otra; r.mesas = alt; } }
      if (r.email) r.aviso_enviado = new Date().toISOString().slice(0, 19); // en modo demo no se envía nada
      rs.push(r); guardar(K_RES, rs);
      return { ok: true, reserva: r };
    },
    async cancelar(codigo, telefono) { await espera(300);
      const rs = demoReservas(), r = rs.find(x => x.codigo === String(codigo).trim().toUpperCase());
      if (!r || soloDigitos(r.telefono).slice(-8) !== soloDigitos(telefono).slice(-8)) return { ok: false, error: "no_encontrada" };
      if (r.estado === "cancelada") return { ok: true, reserva: r };
      r.estado = "cancelada"; r.notas = (r.notas ? r.notas + " · " : "") + "Cancelada por el cliente"; guardar(K_RES, rs);
      return { ok: true, reserva: r };
    },
    async login(pin) { await espera(200); return demoPin(pin) ? { ok: true } : { ok: false, error: "pin" }; },
    async libro(fecha, pin) { if (!demoPin(pin)) return { ok: false, error: "pin" };
      const hoy = ahoraChile().iso, fin = sumarDias(hoy, 30), proximos = {};
      demoReservas().forEach(r => { if (r.fecha < hoy || r.fecha > fin || !ESTADOS_ACTIVOS.includes(r.estado)) return;
        proximos[r.fecha] = proximos[r.fecha] || { reservas: 0, personas: 0 }; proximos[r.fecha].reservas++; proximos[r.fecha].personas += Number(r.personas); });
      // Las reservas de ejemplo antiguas no traen mesa: se les asigna una
      const todas = demoReservas(); let cambio = false;
      todas.filter(r => r.fecha === fecha && ESTADOS_ACTIVOS.includes(r.estado) && r.mesas === undefined).forEach(r => { r.mesas = asignarMesas(r, todas, demoMesas(), CONFIG_BASE); cambio = true; });
      if (cambio) guardar(K_RES, todas);
      return { ok: true, reservas: todas.filter(r => r.fecha === fecha), bloqueos: demoBloqueos().filter(b => b.fecha === fecha),
        slots: calcularDisponibilidad(CONFIG_BASE, todas, demoBloqueos(), fecha, { iso: "0000-00-00", min: 0 }), config: CONFIG_BASE, proximos, mesas: demoMesas() }; },
    async buscar(texto, pin) { if (!demoPin(pin)) return { ok: false, error: "pin" };
      const q = String(texto).toLowerCase(), qd = soloDigitos(texto);
      return { ok: true, reservas: demoReservas().filter(r => r.nombre.toLowerCase().includes(q) || r.codigo.toLowerCase().includes(q)
        || (qd.length >= 4 && soloDigitos(r.telefono).includes(qd))).sort((a, b) => (b.fecha + b.hora).localeCompare(a.fecha + a.hora)).slice(0, 50) }; },
    async estado(codigo, estado, pin) { if (!demoPin(pin)) return { ok: false, error: "pin" };
      const rs = demoReservas(), r = rs.find(x => x.codigo === codigo); if (!r) return { ok: false, error: "no_encontrada" };
      const antes = r.estado; r.estado = estado;
      if (ESTADOS_ACTIVOS.includes(estado) && !ESTADOS_ACTIVOS.includes(antes)) {
        const ocup = mesasOcupadas(rs, r, CONFIG_BASE);
        if (!r.mesas || String(r.mesas).split(",").some(id => ocup[id])) r.mesas = asignarMesas(r, rs, demoMesas(), CONFIG_BASE);
      }
      guardar(K_RES, rs); return { ok: true, reserva: r }; },
    async editar(codigo, cambios, pin) { if (!demoPin(pin)) return { ok: false, error: "pin" };
      const rs = demoReservas(), r = rs.find(x => x.codigo === codigo); if (!r) return { ok: false, error: "no_encontrada" };
      const antes = [r.fecha, r.hora, r.personas, r.zona].join("|");
      ["fecha", "hora", "personas", "zona", "nombre", "telefono", "email", "ocasion", "notas"].forEach(k => { if (k in cambios) r[k] = k === "personas" ? Number(cambios[k]) : cambios[k]; });
      if ([r.fecha, r.hora, r.personas, r.zona].join("|") !== antes && ESTADOS_ACTIVOS.includes(r.estado)) r.mesas = asignarMesas(r, rs, demoMesas(), CONFIG_BASE);
      guardar(K_RES, rs); return { ok: true, reserva: r }; },
    async asignar(codigo, ids, pin, forzar) { if (!demoPin(pin)) return { ok: false, error: "pin" };
      const rs = demoReservas(), r = rs.find(x => x.codigo === codigo); if (!r) return { ok: false, error: "no_encontrada" };
      const ms = demoMesas(), lista = String(ids || "").split(",").map(s => s.trim()).filter(Boolean), eleg = lista.map(id => ms.find(t => t.id === id));
      if (eleg.some(t => !t)) return { ok: false, error: "mesa" };
      if (eleg.length && eleg.some(t => t.zona !== eleg[0].zona)) return { ok: false, error: "sectores" };
      const ocup = mesasOcupadas(rs, r, CONFIG_BASE), choques = lista.filter(id => ocup[id]);
      if (choques.length && !forzar) return { ok: false, error: "ocupada", mesas: choques };
      r.mesas = lista.join(","); if (eleg.length) r.zona = eleg[0].zona; guardar(K_RES, rs); return { ok: true, reserva: r }; },
    async reenviar(codigo, pin) { if (!demoPin(pin)) return { ok: false, error: "pin" };
      const rs = demoReservas(), r = rs.find(x => x.codigo === codigo); if (!r) return { ok: false, error: "no_encontrada" };
      if (!r.email) return { ok: false, error: "sin_correo" }; r.aviso_enviado = new Date().toISOString().slice(0, 19); guardar(K_RES, rs); return { ok: true, reserva: r }; },
    async guardarMesas(lista, pin) { if (!demoPin(pin)) return { ok: false, error: "pin" };
      const ids = lista.map(t => String(t.id).trim()); if (ids.some((id, i) => !id || ids.indexOf(id) !== i)) return { ok: false, error: "repetida" };
      guardar(K_MES, lista); return { ok: true, mesas: lista }; },
    async crear(d, pin, forzar) { if (!demoPin(pin)) return { ok: false, error: "pin" }; return demo.reservar(d, { admin: true, forzar }); },
    async bloquear(b, pin) { if (!demoPin(pin)) return { ok: false, error: "pin" };
      const bl = demoBloqueos(); const n = { id: "B" + Date.now(), fecha: b.fecha, desde: b.desde, hasta: b.hasta, zona: b.zona || "", motivo: b.motivo || "" };
      bl.push(n); guardar(K_BLQ, bl); return { ok: true, bloqueo: n }; },
    async desbloquear(id, pin) { if (!demoPin(pin)) return { ok: false, error: "pin" };
      guardar(K_BLQ, demoBloqueos().filter(b => b.id !== id)); return { ok: true }; },
    async historial(pin) { if (!demoPin(pin)) return { ok: false, error: "pin" }; return { ok: true, reservas: demoReservas(), hoy: ahoraChile().iso }; },
    reiniciarDemo() { try { localStorage.removeItem(K_RES); localStorage.removeItem(K_BLQ); localStorage.removeItem(K_MES); } catch (e) {} }
  };

  /* ---------------- MODO REAL (script de Google) ---------------- */
  async function llamar(params, cuerpo) {
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 30000);
    try {
      const url = RESERVAS_URL + "?" + new URLSearchParams(params || {}).toString();
      const op = cuerpo ? { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(cuerpo) } : {};
      op.signal = ctl.signal; op.cache = "no-store";
      return await fetch(url, op).then(r => r.json());
    } catch (e) { return { ok: false, error: "conexion" }; }
    finally { clearTimeout(to); }
  }
  const real = {
    config: () => llamar({ a: "config" }),
    disponibilidad: fecha => llamar({ a: "disponibilidad", fecha }),
    reservar: d => llamar(null, Object.assign({ accion: "reservar" }, d)),
    cancelar: (codigo, telefono) => llamar(null, { accion: "cancelar", codigo, telefono }),
    login: pin => llamar(null, { accion: "login", pin }),
    libro: (fecha, pin) => llamar(null, { accion: "libro", fecha, pin }),
    buscar: (texto, pin) => llamar(null, { accion: "buscar", texto, pin }),
    estado: (codigo, estado, pin) => llamar(null, { accion: "estado", codigo, estado, pin }),
    editar: (codigo, cambios, pin) => llamar(null, { accion: "editar", codigo, cambios, pin }),
    crear: (d, pin, forzar) => llamar(null, Object.assign({ accion: "crear", pin, forzar: !!forzar }, d)),
    bloquear: (b, pin) => llamar(null, Object.assign({ accion: "bloquear", pin }, b)),
    desbloquear: (id, pin) => llamar(null, { accion: "desbloquear", id, pin }),
    asignar: (codigo, mesas, pin, forzar) => llamar(null, { accion: "asignar", codigo, mesas, pin, forzar: !!forzar }),
    guardarMesas: (mesas, pin) => llamar(null, { accion: "guardarMesas", mesas, pin }),
    reenviar: (codigo, pin) => llamar(null, { accion: "reenviar", codigo, pin }),
    historial: pin => llamar(null, { accion: "historial", pin }),
    reiniciarDemo() {}
  };

  window.AperoReservas = Object.assign({ esDemo: !RESERVAS_URL, CONFIG_BASE, ahoraChile, sumarDias, toMin, toHora, diaSemana, elegirZona },
    RESERVAS_URL ? real : demo);
})();
