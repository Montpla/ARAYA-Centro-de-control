"use client";

// Explorador visual de vivienda y de edificio tipo (capa añadida sobre el
// plano interactivo existente). No lee ni modifica el modelo vivo: solo
// muestra material gráfico del proyecto ARAYA (planos renderizados por
// tipología y panoramas 360° por estancia publicados en la web oficial, y
// los renders del edificio tipo, del residencial y las fotos por estancia
// facilitados por el dueño), servido desde public/explorador/. Además, las
// tres tipologías ofrecen un recorrido 3D completo de la vivienda: un modelo
// orientativo generado a partir del plano (no es material oficial del
// proyecto) que el dueño facilitó ya montado como página autocontenida.
// La tipología se deduce de la planta, igual que en la web oficial:
// planta 1 Garden, planta 2 Balcony Flex, planta 3 Sunset.

import { useCallback, useEffect, useRef, useState } from "react";
import type { Building, Unit } from "./demo-data";
import { isUnitAvailable } from "./unit-availability";

type Typology = {
  name: string;
  detail: string;
  // Plano por defecto y variantes opcionales (la Sunset, dúplex, publica
  // dos: el de su planta 3 y el de su planta 4).
  plans: Array<{ id: string; label: string; src: string }>;
};

const TYPOLOGIES: Record<number, Typology> = {
  1: {
    name: "Garden",
    detail: "Planta 1 · 86 m² + 40 m² de patio privado",
    plans: [{ id: "garden", label: "Plano Garden", src: "/explorador/plano-garden.png" }],
  },
  2: {
    // En la planta 2 la web oficial publica Balcony y Balcony Flex; el modelo
    // de datos no distingue la tipología por unidad, así que se muestra la
    // Flex (la versión vigente en la web oficial) y queda constancia aquí.
    name: "Balcony Flex",
    detail: "Planta 2 · 86 m² con balcón",
    plans: [{ id: "balcony-flex", label: "Plano Balcony Flex", src: "/explorador/plano-balcony-flex.webp" }],
  },
  3: {
    // La Sunset es una vivienda dúplex: su planta principal está en la
    // planta 3 y la terraza, en la planta 4. Publica un plano por nivel y
    // el de la planta 3 es el que se muestra primero.
    name: "Sunset",
    detail: "Dúplex en plantas 3 y 4 · 86 m² + 34 m² de terraza en la planta 4",
    plans: [
      { id: "sunset-planta3", label: "Planta 3", src: "/explorador/plano-sunset-planta3.jpg" },
      { id: "sunset-planta4", label: "Planta 4", src: "/explorador/plano-sunset-planta4.jpg" },
    ],
  },
};

export function typologyForFloor(floor: number): Typology {
  return TYPOLOGIES[floor] ?? TYPOLOGIES[1];
}

// Estancias con panorama 360° oficial, publicado en la web del proyecto.
const ROOMS_360 = [
  { id: "sala", label: "Sala", src: "/explorador/360-sala.jpg" },
  { id: "cocina", label: "Cocina", src: "/explorador/360-cocina.jpg" },
  { id: "hab-principal", label: "Habitación principal", src: "/explorador/360-hab-principal.jpg" },
  { id: "hab-secundaria", label: "Habitación secundaria", src: "/explorador/360-hab-secundaria.jpg" },
] as const;

type RoomId = (typeof ROOMS_360)[number]["id"];

// Recorrido 3D completo de la vivienda: existen el de la planta 1
// (tipología Garden), el de la planta 2 (tipología Balcony Flex) y el
// del dúplex Sunset (plantas 3 y 4, con un solo recorrido para los dos
// niveles), cada uno una página autocontenida con su propio visor
// (Three.js) que se incrusta tal cual en un iframe. Son modelos
// orientativos generados a partir del plano, no material oficial.
const TOUR_3D_BY_FLOOR: Record<number, { src: string; label: string }> = {
  1: { src: "/explorador/recorrido-planta1/", label: "Recorrido 3D" },
  2: { src: "/explorador/recorrido-planta2/", label: "Recorrido 3D" },
  3: { src: "/explorador/recorrido-duplex/", label: "Recorrido 3D" },
};

// Estancias sin panorama 360° publicado: se muestran como foto (imagen
// normal, sin visor) con los renders facilitados por el dueño. Baño y
// vestidor se ofrecen en todas las tipologías; el espacio exterior depende
// de la planta, como en el propio proyecto: patio en la planta 1 (Garden,
// que no tiene balcón), balcón solo en la planta 2 (Balcony Flex) y
// terraza solo en la Sunset (en su planta 4).
// Regla del dueño: las estancias que ya tienen panorama 360° (sala,
// cocina y las dos habitaciones) NO llevan foto, porque duplicaría el
// panorama; por eso tampoco va en el balcón la foto de la sala con salida
// al balcón.
type PhotoTab = {
  id: string;
  label: string;
  images: Array<{ src: string; alt: string; caption: string }>;
};

function photoTabsForFloor(floor: number): PhotoTab[] {
  const exterior: PhotoTab =
    floor === 3
      ? {
          id: "terraza",
          label: "Terraza",
          images: [
            {
              src: "/explorador/foto-terraza.jpg",
              alt: "Terraza superior de la tipología Sunset, con pérgola",
              caption: "Terraza superior con pérgola",
            },
          ],
        }
      : floor === 2
        ? {
            id: "balcon",
            label: "Balcón",
            images: [
              {
                src: "/explorador/foto-balcon.jpg",
                alt: "Balcón de la vivienda",
                caption: "Balcón",
              },
            ],
          }
        : {
            id: "patio",
            label: "Patio",
            images: [
              {
                src: "/explorador/foto-patio.jpg",
                alt: "Patio de la vivienda Garden, con piscina y barbacoa",
                caption: "Patio con piscina",
              },
            ],
          };
  return [
    {
      id: "bano",
      label: "Baño",
      images: [{ src: "/explorador/foto-bano.jpg", alt: "Baño de la vivienda", caption: "Baño" }],
    },
    {
      id: "vestidor",
      label: "Vestidor",
      images: [{ src: "/explorador/foto-vestidor.jpg", alt: "Vestidor de la vivienda", caption: "Vestidor" }],
    },
    exterior,
  ];
}

// ---------------------------------------------------------------------------
// Visor 360° mínimo (WebGL, sin dependencias): pinta el panorama
// equirectangular en un quad con un shader y permite arrastrar para mirar
// alrededor y usar la rueda para acercar/alejar. Usa un único contexto
// WebGL por instancia, reutilizado entre panoramas (ver glRef más abajo).
// Si WebGL no está disponible, reduce la imagen con un canvas 2D antes de
// subirla como textura cuando supera el tamaño máximo de textura del
// equipo o cuando sus dimensiones no son potencia de dos (en WebGL1 una
// textura así, con el eje horizontal en REPEAT, queda incompleta y el
// shader muestrea negro); si ni así es posible, muestra la imagen plana
// como alternativa.
// ---------------------------------------------------------------------------

const VERT_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform float uYaw;
uniform float uPitch;
uniform float uFov;
uniform float uAspect;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  p.x *= uAspect;
  float f = 1.0 / tan(uFov * 0.5);
  vec3 dir = normalize(vec3(p.x, p.y, -f));
  float cp = cos(uPitch);
  float sp = sin(uPitch);
  dir = vec3(dir.x, cp * dir.y - sp * dir.z, sp * dir.y + cp * dir.z);
  float cy = cos(uYaw);
  float sy = sin(uYaw);
  dir = vec3(cy * dir.x + sy * dir.z, dir.y, -sy * dir.x + cy * dir.z);
  float lon = atan(dir.x, -dir.z);
  float lat = asin(clamp(dir.y, -1.0, 1.0));
  vec2 uv = vec2(lon / 6.28318530718 + 0.5, lat / 3.14159265359 + 0.5);
  gl_FragColor = texture2D(uTex, uv);
}
`;

function esPotenciaDeDos(n: number) {
  return n > 0 && (n & (n - 1)) === 0;
}

// Mayor potencia de dos que no supera n (para n >= 1).
function mayorPotenciaDeDos(n: number) {
  return n <= 1 ? 1 : 2 ** Math.floor(Math.log2(n));
}

function compileShader(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function PanoramaViewer({ src, label }: { src: string; label: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // Contexto WebGL de la instancia: se crea una sola vez sobre el mismo
  // canvas y se reutiliza al cambiar de panorama (el padre ya no remonta el
  // visor por estancia). Crear un contexto nuevo en cada cambio de pestaña
  // agotaba el límite de contextos de Safari en iOS y los panoramas
  // siguientes al primero salían en negro; por eso el efecto de abajo solo
  // sustituye la textura sobre el contexto compartido.
  const glRef = useRef<WebGLRenderingContext | null>(null);
  // El fallo se anota con el src al que pertenece, para no arrastrarlo al
  // cambiar de estancia sin necesidad de un efecto que reinicie estado.
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const failed = failedFor === src;
  const setFailed = useCallback(() => setFailedFor(src), [src]);

  // Solo al desmontar el visor se libera el contexto de forma inmediata;
  // sin esto el navegador lo retiene hasta el recolector de basura y los
  // contextos se acumulan al abrir y cerrar fichas.
  useEffect(() => {
    return () => {
      const gl = glRef.current;
      glRef.current = null;
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = glRef.current ?? canvas.getContext("webgl", { antialias: true, alpha: false });
    if (!gl || gl.isContextLost()) {
      setFailed();
      return;
    }
    glRef.current = gl;
    // Si el navegador retira el contexto (presión de memoria en iOS), se
    // pasa a la imagen plana en vez de dejar el canvas en negro.
    const onContextLost = (event: Event) => {
      event.preventDefault();
      setFailed();
    };
    canvas.addEventListener("webglcontextlost", onContextLost);
    const vert = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const frag = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    const program = gl.createProgram();
    if (!vert || !frag || !program) {
      setFailed();
      return;
    }
    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      setFailed();
      return;
    }
    gl.useProgram(program);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(program, "aPos");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const uTex = gl.getUniformLocation(program, "uTex");
    const uYaw = gl.getUniformLocation(program, "uYaw");
    const uPitch = gl.getUniformLocation(program, "uPitch");
    const uFov = gl.getUniformLocation(program, "uFov");
    const uAspect = gl.getUniformLocation(program, "uAspect");

    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    // Textura 1x1 provisional mientras carga la imagen.
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array([24, 28, 34]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    let disposed = false;
    const image = new Image();
    image.onload = () => {
      if (disposed) return;
      const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
      let targetW = image.naturalWidth;
      let targetH = image.naturalHeight;
      if (targetW > maxSize || targetH > maxSize) {
        const scale = Math.min(maxSize / targetW, maxSize / targetH);
        targetW = Math.max(1, Math.floor(targetW * scale));
        targetH = Math.max(1, Math.floor(targetH * scale));
      }
      // En WebGL1, una textura con WRAP_S en REPEAT (imprescindible para
      // que el panorama cierre sin costura) solo es válida si ambos ejes
      // son potencia de dos; si no, la textura queda incompleta y el
      // shader pinta negro. Es el caso de los panoramas de cocina y
      // habitaciones (2560×1280) frente al de la sala (8192×4096): por
      // eso solo se veía la sala. Se baja cada eje a la mayor potencia
      // de dos que no lo supera.
      if (!esPotenciaDeDos(targetW)) targetW = mayorPotenciaDeDos(targetW);
      if (!esPotenciaDeDos(targetH)) targetH = mayorPotenciaDeDos(targetH);
      let source: TexImageSource = image;
      if (targetW !== image.naturalWidth || targetH !== image.naturalHeight) {
        const off = document.createElement("canvas");
        off.width = targetW;
        off.height = targetH;
        const ctx = off.getContext("2d");
        if (!ctx) {
          setFailed();
          return;
        }
        ctx.drawImage(image, 0, 0, targetW, targetH);
        source = off;
      }
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source);
    };
    image.onerror = () => {
      if (!disposed) setFailed();
    };
    image.src = src;

    const view = { yaw: 0, pitch: 0, fov: (75 * Math.PI) / 180 };
    let dragging = false;
    let lastX = 0;
    let lastY = 0;

    const onPointerDown = (event: PointerEvent) => {
      dragging = true;
      lastX = event.clientX;
      lastY = event.clientY;
      canvas.setPointerCapture(event.pointerId);
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!dragging) return;
      const dx = event.clientX - lastX;
      const dy = event.clientY - lastY;
      lastX = event.clientX;
      lastY = event.clientY;
      view.yaw += dx * 0.0032;
      view.pitch = Math.max(-1.35, Math.min(1.35, view.pitch + dy * 0.0032));
    };
    const onPointerUp = (event: PointerEvent) => {
      dragging = false;
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    };
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const next = view.fov + Math.sign(event.deltaY) * 0.08;
      view.fov = Math.max((35 * Math.PI) / 180, Math.min((95 * Math.PI) / 180, next));
    };
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);
    canvas.addEventListener("wheel", onWheel, { passive: false });

    let raf = 0;
    const render = () => {
      if (disposed) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.floor(canvas.clientWidth * dpr));
      const height = Math.max(1, Math.floor(canvas.clientHeight * dpr));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform1i(uTex, 0);
      gl.uniform1f(uYaw, view.yaw);
      gl.uniform1f(uPitch, view.pitch);
      gl.uniform1f(uFov, view.fov);
      gl.uniform1f(uAspect, canvas.width / canvas.height);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      raf = requestAnimationFrame(render);
    };
    raf = requestAnimationFrame(render);

    return () => {
      // Limpieza al cambiar de panorama: se borran la textura y los
      // recursos de ESTE src, pero el contexto se conserva (es el de la
      // instancia, en glRef) para reutilizarlo con el panorama siguiente.
      disposed = true;
      cancelAnimationFrame(raf);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      gl.deleteTexture(texture);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      gl.deleteShader(vert);
      gl.deleteShader(frag);
    };
  }, [src, setFailed]);

  if (failed) {
    return (
      <figure className="visual-pano-fallback">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={`Panorama de ${label}`} />
        <figcaption>Vista panorámica de {label} (imagen plana: el visor 360° no está disponible en este equipo).</figcaption>
      </figure>
    );
  }
  return (
    <div className="visual-pano">
      <canvas ref={canvasRef} className="visual-pano-canvas" role="img" aria-label={`Recorrido 360° de ${label}: arrastra para mirar alrededor`} />
      <span className="visual-pano-hint">360° · arrastra para mirar alrededor</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Vídeo de presentación del proyecto: el vuelo por el residencial y el
// interior de la vivienda tipo, con la locución del dueño. Es el mismo
// para las tres tipologías. Se monta solo cuando su pestaña está activa
// (preload="none": no se descarga hasta que el visitante lo abre) y al
// desmontarse —al cambiar de pestaña— se pausa la reproducción.
// ---------------------------------------------------------------------------

const PROMO_VIDEO = { src: "/explorador/video-araya.mp4", poster: "/explorador/video-araya-poster.jpg" };

function PromotionalVideo() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const node = videoRef.current;
    return () => {
      node?.pause();
    };
  }, []);
  return (
    <figure className="visual-video">
      <video ref={videoRef} src={PROMO_VIDEO.src} poster={PROMO_VIDEO.poster} controls preload="none" playsInline />
      <figcaption>Vídeo de presentación del proyecto ARAYA: el residencial y el interior de la vivienda tipo.</figcaption>
    </figure>
  );
}

// ---------------------------------------------------------------------------
// Explorador de una vivienda: plano renderizado de su tipología, por
// estancia el panorama 360° oficial donde lo hay, y foto donde no hay
// panorama (o como complemento). La planta 2 suma el recorrido 3D
// completo de la vivienda, incrustado como página propia, y todas las
// tipologías comparten el vídeo de presentación del proyecto. Se inserta
// como añadido en la ficha de apartamento existente; no sustituye
// ningún dato de la ficha.
// ---------------------------------------------------------------------------

export function UnitVisualExplorer({ floor, unitCode }: { floor: number; unitCode?: string }) {
  const typology = typologyForFloor(floor);
  // Al cambiar de vivienda/planta se vuelve al plano y a la primera variante:
  // el estado recuerda a qué vivienda pertenece y se ajusta durante el
  // renderizado si ya no coincide (patrón recomendado por React).
  const instanceKey = `${floor}|${unitCode ?? ""}`;
  const [selection, setSelection] = useState<{ forKey: string; planId: string; room: RoomId | null; photo: string | null; tour: boolean; video: boolean }>({
    forKey: instanceKey,
    planId: typology.plans[0].id,
    room: null,
    photo: null,
    tour: false,
    video: false,
  });
  if (selection.forKey !== instanceKey) {
    setSelection({ forKey: instanceKey, planId: typology.plans[0].id, room: null, photo: null, tour: false, video: false });
  }
  const planId = selection.planId;
  const room = selection.room;
  const photo = selection.photo;
  const tour = selection.tour;
  const video = selection.video;
  const setPlanId = (id: string) => setSelection((current) => ({ ...current, planId: id }));
  // Recorrido 3D, estancia 360°, foto y vídeo se excluyen entre sí: al
  // elegir una vista se limpian las demás, y el plano es la vista cuando
  // no hay ninguna de las cuatro.
  const setRoom = (id: RoomId | null) => setSelection((current) => ({ ...current, room: id, photo: null, tour: false, video: false }));
  const setPhoto = (id: string | null) => setSelection((current) => ({ ...current, photo: id, room: null, tour: false, video: false }));
  const setTour = () => setSelection((current) => ({ ...current, tour: true, room: null, photo: null, video: false }));
  const setVideo = () => setSelection((current) => ({ ...current, video: true, room: null, photo: null, tour: false }));

  const plan = typology.plans.find((item) => item.id === planId) ?? typology.plans[0];
  const activeRoom = ROOMS_360.find((item) => item.id === room) ?? null;
  const photoTabs = photoTabsForFloor(floor);
  const activePhoto = photoTabs.find((item) => item.id === photo) ?? null;
  const tour3d = TOUR_3D_BY_FLOOR[floor] ?? null;
  const showingTour = tour && tour3d !== null;
  const showingVideo = video;
  const showingPlan = !activeRoom && !activePhoto && !showingTour && !showingVideo;

  return (
    <section className="visual-explorer" aria-label="Explorador visual de la vivienda">
      <div className="visual-explorer-head">
        <span className="visual-kicker">PLANO Y RECORRIDO 360°</span>
        <strong>
          Tipología {typology.name}
          {unitCode ? ` · Apartamento ${unitCode}` : ""}
          {unitCode && isUnitAvailable(unitCode) ? <span className="visual-availability-badge">Disponible</span> : null}
        </strong>
        <small>{typology.detail}</small>
      </div>
      <div className="visual-tabs" role="tablist" aria-label="Plano, recorrido 3D, vídeo, estancias en 360° y fotos">
        <button type="button" role="tab" aria-selected={showingPlan} className={showingPlan ? "active" : ""} onClick={() => setPhoto(null)}>
          Plano
        </button>
        {tour3d && (
          <button type="button" role="tab" aria-selected={showingTour} className={showingTour ? "active" : ""} onClick={setTour}>
            {tour3d.label}
          </button>
        )}
        <button type="button" role="tab" aria-selected={showingVideo} className={showingVideo ? "active" : ""} onClick={setVideo}>
          Vídeo
        </button>
        {ROOMS_360.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={room === item.id}
            className={room === item.id ? "active" : ""}
            onClick={() => setRoom(item.id)}
          >
            {item.label} 360°
          </button>
        ))}
        {photoTabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={photo === item.id}
            className={photo === item.id ? "active" : ""}
            onClick={() => setPhoto(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      {showingVideo ? (
        <PromotionalVideo />
      ) : showingTour && tour3d ? (
        <figure className="visual-tour3d">
          <iframe
            src={tour3d.src}
            title={`Recorrido 3D de la tipología ${typology.name} (planta ${floor})`}
            allowFullScreen
            loading="lazy"
          />
          <figcaption>
            Modelo 3D orientativo generado a partir del plano de la tipología {typology.name}; no es material oficial del proyecto ARAYA.
          </figcaption>
        </figure>
      ) : activeRoom ? (
        // Sin key por estancia: la misma instancia del visor reutiliza su
        // contexto WebGL y solo cambia la textura al cambiar de panorama.
        <PanoramaViewer src={activeRoom.src} label={activeRoom.label} />
      ) : activePhoto ? (
        <div className="visual-photos">
          {activePhoto.images.map((image) => (
            <figure key={image.src} className="visual-plan">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={image.src} alt={image.alt} />
              <figcaption>
                {image.caption}. Imagen del proyecto ARAYA (foto, sin recorrido 360°).
              </figcaption>
            </figure>
          ))}
        </div>
      ) : (
        <figure className="visual-plan">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={plan.src} alt={`Plano renderizado de la tipología ${typology.name}`} />
          {typology.plans.length > 1 && (
            <div className="visual-plan-variants" role="tablist" aria-label="Variantes del plano">
              {typology.plans.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={plan.id === item.id}
                  className={plan.id === item.id ? "active" : ""}
                  onClick={() => setPlanId(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
          <figcaption>Plano oficial de la tipología publicado por el proyecto ARAYA.</figcaption>
        </figure>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Vista del edificio tipo para el selector de edificio del plano. Todos los
// edificios de ARAYA comparten el mismo modelo (3 plantas, una tipología
// por planta), así que la vista es la del edificio tipo. Tres modos: el
// render aislado del edificio (vista 3D), el render frontal y la lista de
// plantas apiladas. En los renders, cada vivienda del edificio abierto
// lleva su propia marca sobre la imagen, en su posición en la fachada
// (bloque izquierdo/derecho × planta), y al pincharla se abre directamente
// su ficha reutilizando el onSelectUnit del padre, sin paso intermedio de
// planta. Las posiciones de las marcas son aproximadas — sobre un render
// en perspectiva no hay una separación exacta entre viviendas — y quedan
// como constantes ajustables en BUILDING_IMAGES. La lista de plantas se
// queda como vía alternativa. Si un render no carga, se pasa a la lista
// de plantas.
// ---------------------------------------------------------------------------

type BuildingViewId = "tipo3d" | "frontal" | "plantas";

const BUILDING_IMAGES: Record<
  Exclude<BuildingViewId, "plantas">,
  { src: string; alt: string; markers: Record<string, { left: number; top: number }> }
> = {
  // Render aislado sobre base circular (1170×943): bloque izquierdo con
  // centro en el 27 % del ancho y bloque derecho en el 71 %; las viviendas
  // de la planta 3 caen algo más altas en el bloque derecho por la
  // perspectiva en tres cuartos.
  tipo3d: {
    src: "/explorador/edificio-tipo-3d.jpg",
    alt: "Render del edificio tipo de ARAYA visto en tres cuartos",
    markers: {
      "301": { left: 27, top: 41 },
      "302": { left: 71, top: 39 },
      "201": { left: 27, top: 53 },
      "202": { left: 71, top: 51 },
      "101": { left: 27, top: 64 },
      "102": { left: 71, top: 62 },
    },
  },
  // Render frontal (1170×944): bloque izquierdo con centro en el 21 % del
  // ancho y bloque derecho en el 91 %; las tres plantas quedan repartidas
  // entre el 40 % y el 70 % del alto.
  frontal: {
    src: "/explorador/edificio-frontal.jpg",
    alt: "Render frontal del edificio tipo de ARAYA",
    markers: {
      "301": { left: 21, top: 40 },
      "302": { left: 91, top: 40 },
      "201": { left: 21, top: 55 },
      "202": { left: 91, top: 55 },
      "101": { left: 21, top: 70 },
      "102": { left: 91, top: 70 },
    },
  },
};

function BuildingImageView({
  view,
  units,
  onSelectUnit,
  onImageError,
  onlyAvailable = false,
}: {
  view: Exclude<BuildingViewId, "plantas">;
  units: Unit[];
  onSelectUnit: (unit: Unit) => void;
  onImageError: (view: Exclude<BuildingViewId, "plantas">) => void;
  // Con el interruptor «Solo disponibles» activo, las marcas de las
  // viviendas no disponibles se atenúan mucho más (ver el plano).
  onlyAvailable?: boolean;
}) {
  const image = BUILDING_IMAGES[view];
  return (
    <figure className="visual-building-image">
      <div className="visual-building-frame">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={image.src} alt={image.alt} onError={() => onImageError(view)} />
        {units.map((unit) => {
          const number = unit.code.split("-")[1] ?? unit.code;
          const marker = image.markers[number];
          if (!marker) return null;
          // Disponibilidad comercial (app/unit-availability.ts): la marca
          // de una vivienda disponible va en verde y la de las demás, como
          // la de siempre pero algo atenuada; la posición no cambia.
          const available = isUnitAvailable(unit.code);
          const markerClass = available
            ? "visual-unit-marker is-available"
            : `visual-unit-marker is-unavailable${onlyAvailable ? " is-dimmed" : ""}`;
          return (
            <button
              key={unit.id}
              type="button"
              className={markerClass}
              style={{ left: `${marker.left}%`, top: `${marker.top}%` }}
              aria-label={`Apartamento ${number}${available ? " (disponible)" : ""}: ver ficha y recorrido 360°`}
              onClick={() => onSelectUnit(unit)}
            >
              {number}
            </button>
          );
        })}
      </div>
      <figcaption>Edificio tipo de ARAYA: pincha un apartamento sobre la imagen.</figcaption>
    </figure>
  );
}

export function BuildingVisualPicker({
  building,
  onSelectUnit,
  onlyAvailable = false,
}: {
  building: Building;
  onSelectUnit: (unit: Unit) => void;
  // Interruptor «Solo disponibles» del plano: atenúa más las marcas de
  // las viviendas no disponibles en los renders del edificio.
  onlyAvailable?: boolean;
}) {
  const [floor, setFloor] = useState<number | null>(null);
  const [view, setView] = useState<BuildingViewId>("tipo3d");
  const [failedViews, setFailedViews] = useState<Array<Exclude<BuildingViewId, "plantas">>>([]);
  // Si el render de la vista actual no carga, esa vista queda descartada y
  // se muestra la lista de plantas (que no depende de ninguna imagen).
  const effectiveView: BuildingViewId = view !== "plantas" && failedViews.includes(view) ? "plantas" : view;
  const onImageError = useCallback((failed: Exclude<BuildingViewId, "plantas">) => {
    setFailedViews((current) => (current.includes(failed) ? current : [...current, failed]));
  }, []);
  const floorsTopDown = [3, 2, 1];
  const floorUnits = floor === null ? [] : building.units.filter((unit) => unit.floor === floor);
  const typology = floor === null ? null : typologyForFloor(floor);
  // Plano mostrado en el detalle de planta: por defecto el primero de la
  // tipología; si esta publica más de uno (la Sunset, dúplex: Planta 3 y
  // Planta 4), el detalle ofrece el mismo selector de variantes que la
  // ficha de la vivienda. La elección se recuerda por planta y al cambiar
  // de planta se vuelve al primer plano.
  const [detailPlanSelection, setDetailPlanSelection] = useState<{ forFloor: number; planId: string } | null>(null);
  const detailPlanId = detailPlanSelection !== null && detailPlanSelection.forFloor === floor ? detailPlanSelection.planId : null;
  const detailPlan = typology?.plans.find((item) => item.id === detailPlanId) ?? typology?.plans[0] ?? null;

  return (
    <section className="visual-building" aria-label="Edificio tipo por plantas">
      <span className="visual-kicker">EDIFICIO TIPO · PINCHA UN APARTAMENTO</span>
      <div className="visual-tabs" role="tablist" aria-label="Vista del edificio tipo">
        <button
          type="button"
          role="tab"
          aria-selected={effectiveView === "tipo3d"}
          className={effectiveView === "tipo3d" ? "active" : ""}
          disabled={failedViews.includes("tipo3d")}
          onClick={() => setView("tipo3d")}
        >
          Vista 3D
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={effectiveView === "frontal"}
          className={effectiveView === "frontal" ? "active" : ""}
          disabled={failedViews.includes("frontal")}
          onClick={() => setView("frontal")}
        >
          Vista frontal
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={effectiveView === "plantas"}
          className={effectiveView === "plantas" ? "active" : ""}
          onClick={() => setView("plantas")}
        >
          Plantas
        </button>
      </div>
      {effectiveView !== "plantas" ? (
        <BuildingImageView view={effectiveView} units={building.units} onSelectUnit={onSelectUnit} onImageError={onImageError} onlyAvailable={onlyAvailable} />
      ) : (
        <div className="visual-floors">
          {floorsTopDown.map((item) => {
            const info = typologyForFloor(item);
            const count = building.units.filter((unit) => unit.floor === item).length;
            return (
              <button
                key={item}
                type="button"
                className={`visual-floor-layer floor-${item} ${floor === item ? "active" : ""}`}
                aria-pressed={floor === item}
                onClick={() => setFloor(floor === item ? null : item)}
              >
                <span>Planta {item}</span>
                <strong>{info.name}</strong>
                <small>
                  {info.detail.split("·")[1]?.trim() ?? info.detail} · {count} apartamentos
                </small>
              </button>
            );
          })}
        </div>
      )}
      {effectiveView === "plantas" && floor !== null && typology && detailPlan && (
        <div className="visual-floor-detail">
          <figure className="visual-plan compact">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={detailPlan.src}
              alt={
                typology.plans.length > 1
                  ? `Plano renderizado de la ${detailPlan.label} (${typology.name})`
                  : `Plano renderizado de la planta ${floor} (${typology.name})`
              }
            />
            {typology.plans.length > 1 && (
              <div className="visual-plan-variants" role="tablist" aria-label="Variantes del plano">
                {typology.plans.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={detailPlan.id === item.id}
                    className={detailPlan.id === item.id ? "active" : ""}
                    onClick={() => setDetailPlanSelection({ forFloor: floor, planId: item.id })}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            )}
            <figcaption>
              {typology.plans.length > 1 ? detailPlan.label : `Planta ${floor}`} · {typology.name}. Plano oficial de la tipología.
            </figcaption>
          </figure>
          <div className="visual-floor-units">
            {floorUnits.map((unit) => (
              <button key={unit.id} type="button" className="visual-unit-button" onClick={() => onSelectUnit(unit)}>
                <span>Apartamento</span>
                <strong>{unit.code.split("-")[1] ?? unit.code}</strong>
                <small>Ver ficha y recorrido 360°</small>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
