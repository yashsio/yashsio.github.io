(() => {
    const main = document.querySelector("main");
    const canvas = document.getElementById("space");
    const ctx = canvas.getContext("2d");
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const reveal = () => main.classList.add("loaded");
    if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(reveal);
        setTimeout(reveal, 700);
    } else {
        window.addEventListener("load", reveal);
    }

    if (!ctx) return;

    const TAU = Math.PI * 2;
    const STAR_COLORS = ["#ffffff", "#ffffff", "#ffffff", "#ffffff", "#eef1f8", "#f5ecdc"];

    let w = 0, h = 0, dpr = 1;
    let stars = [];
    let particles = [];
    let scheduled = [];
    let running = false;
    let last = 0;
    let t0 = 0;
    let nextMeteor = 0;
    let milkyway = null;
    const mouse = { x: 0, y: 0, tx: 0, ty: 0 };

    const spriteCache = new Map();

    const rand = (a, b) => a + Math.random() * (b - a);
    const pick = (arr) => arr[(Math.random() * arr.length) | 0];
    const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;

    function hexA(hex, a) {
        const n = parseInt(hex.slice(1), 16);
        return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
    }

    function glowSprite(color) {
        let s = spriteCache.get(color);
        if (s) return s;
        const size = 64;
        const c = document.createElement("canvas");
        c.width = c.height = size;
        const g = c.getContext("2d");
        const grd = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
        grd.addColorStop(0, color);
        grd.addColorStop(0.22, hexA(color, 0.6));
        grd.addColorStop(0.55, hexA(color, 0.16));
        grd.addColorStop(1, hexA(color, 0));
        g.fillStyle = grd;
        g.fillRect(0, 0, size, size);
        spriteCache.set(color, c);
        return c;
    }

    function buildMilkyway() {
        const c = document.createElement("canvas");
        c.width = Math.max(w, 1);
        c.height = Math.max(h, 1);
        const g = c.getContext("2d");
        const big = Math.max(w, h);

        g.save();
        g.translate(w / 2, h / 2);
        g.rotate(-0.42);
        const band = Math.max(h * 0.3, 170);

        const lg = g.createLinearGradient(0, -band, 0, band);
        lg.addColorStop(0, "rgba(210, 215, 230, 0)");
        lg.addColorStop(0.5, "rgba(210, 215, 230, 0.045)");
        lg.addColorStop(1, "rgba(210, 215, 230, 0)");
        g.fillStyle = lg;
        g.fillRect(-big, -band, big * 2, band * 2);

        const dots = Math.min(Math.round((w * h) / 1100), 2200);
        for (let i = 0; i < dots; i++) {
            const x = rand(-big * 0.6, big * 0.6);
            const yo = gauss() * band * 0.85;
            const falloff = Math.max(1 - Math.abs(yo) / (band * 1.15), 0);
            const a = rand(0.05, 0.34) * falloff;
            if (a <= 0.02) continue;
            const sz = rand(0.4, 1.1);
            g.globalAlpha = a;
            const r = Math.random();
            g.fillStyle = r < 0.9 ? "#ffffff" : r < 0.96 ? "#e8ecf5" : "#f0ecdc";
            g.fillRect(x, yo, sz, sz);
        }
        g.globalAlpha = 1;
        g.restore();

        milkyway = c;
    }

    function makeStar() {
        const r = Math.random();
        const layer = r < 0.62 ? 0 : r < 0.9 ? 1 : 2;
        const size = [rand(0.5, 1), rand(0.9, 1.5), rand(1.5, 2.2)][layer];
        return {
            x: rand(0, w),
            y: rand(0, h),
            layer,
            size,
            color: pick(STAR_COLORS),
            tw: rand(0.2, 0.8),
            phase: rand(0, TAU),
            steady: Math.random() < 0.45,
            bright: rand(0.3, 1) * (layer === 0 ? 0.7 : 1),
            glow: layer === 2 || (layer === 1 && Math.random() < 0.12),
        };
    }

    function buildStars() {
        const count = Math.min(Math.max(Math.round((w * h) / 2100), 180), 620);
        stars = [];
        for (let i = 0; i < count; i++) stars.push(makeStar());
    }

    function resize() {
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        w = window.innerWidth;
        h = window.innerHeight;
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
        canvas.style.width = w + "px";
        canvas.style.height = h + "px";
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        buildStars();
        buildMilkyway();
    }
    resize();
    window.addEventListener("resize", resize);

    function wake() {
        if (!running) {
            running = true;
            last = performance.now();
            requestAnimationFrame(tick);
        }
    }

    function spawnMeteor() {
        const fromLeft = Math.random() < 0.5;
        const sp = rand(1100, 1700);
        const slope = rand(0.08, 0.35);
        const travel = rand(0.7, 1.15) * (w + 240);
        particles.push({
            type: "meteor",
            x: fromLeft ? -100 : w + 100,
            y: rand(-h * 0.1, h * 0.45),
            vx: fromLeft ? sp : -sp,
            vy: sp * slope,
            size: rand(1.2, 2.2),
            len: rand(110, 280),
            color: pick(["#ffffff", "#ffffff", "#eef2fa"]),
            age: 0,
            ttl: travel / sp,
        });
        wake();
    }

    function welcome() {
        scheduled.push({ at: 1600, fn: spawnMeteor });
        wake();
    }

    function update(p, dt) {
        p.age += dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;

        const dead = p.age > p.ttl ||
            p.x < -460 || p.x > w + 460 || p.y > h + 460 || p.y < -460;
        if (dead) return false;

        draw(p);
        return true;
    }

    function draw(p) {
        const a = Math.min(p.age / 0.1, 1) * Math.min((p.ttl - p.age) / 0.4, 1) * 0.8;
        if (a <= 0.01) return;
        const speed = Math.hypot(p.vx, p.vy) || 1;
        const ux = p.vx / speed;
        const uy = p.vy / speed;
        for (let i = 0; i < 14; i++) {
            const t = i / 14;
            const d = t * p.len;
            const r = p.size * (1 - t * 0.85);
            ctx.globalAlpha = a * (1 - t) * (1 - t) * 0.7;
            ctx.drawImage(
                glowSprite(p.color),
                p.x - ux * d - r * 2.6,
                p.y - uy * d - r * 2.6,
                r * 5.2,
                r * 5.2
            );
        }
        ctx.globalAlpha = a;
        ctx.drawImage(
            glowSprite("#ffffff"),
            p.x - p.size * 1.3,
            p.y - p.size * 1.3,
            p.size * 2.6,
            p.size * 2.6
        );
    }

    function drawStars(now) {
        const t = now / 1000;
        for (let i = 0; i < stars.length; i++) {
            const s = stars[i];
            const a = s.steady
                ? s.bright
                : s.bright * (0.78 + 0.22 * Math.sin(t * s.tw * TAU + s.phase));
            if (a <= 0.03) continue;
            const x = s.x + mouse.x * (s.layer + 1) * 4;
            const y = s.y + mouse.y * (s.layer + 1) * 3;
            if (s.glow) {
                const r = s.size * 3.4;
                ctx.globalAlpha = a * 0.28;
                ctx.drawImage(glowSprite(s.color), x - r, y - r, r * 2, r * 2);
                ctx.globalAlpha = a;
                ctx.drawImage(glowSprite(s.color), x - s.size, y - s.size, s.size * 2, s.size * 2);
            } else {
                ctx.globalAlpha = a;
                ctx.fillStyle = s.color;
                ctx.fillRect(x - s.size / 2, y - s.size / 2, s.size, s.size);
            }
        }
        ctx.globalAlpha = 1;
    }

    function renderBackground(now) {
        ctx.clearRect(0, 0, w, h);
        ctx.globalCompositeOperation = "lighter";
        if (milkyway) ctx.drawImage(milkyway, 0, 0, w, h);
        drawStars(now);
    }

    function tick(now) {
        const dt = Math.min((now - last) / 1000, 0.05);
        last = now;
        const since = now - t0;

        mouse.x += (mouse.tx - mouse.x) * Math.min(dt * 3, 1);
        mouse.y += (mouse.ty - mouse.y) * Math.min(dt * 3, 1);

        for (let i = scheduled.length - 1; i >= 0; i--) {
            if (since >= scheduled[i].at) {
                scheduled[i].fn();
                scheduled.splice(i, 1);
            }
        }

        if (now >= nextMeteor) {
            nextMeteor = now + rand(4000, 8000);
            if (document.visibilityState === "visible") spawnMeteor();
        }

        renderBackground(now);

        for (let i = particles.length - 1; i >= 0; i--) {
            if (!update(particles[i], dt)) particles.splice(i, 1);
        }

        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = "source-over";

        requestAnimationFrame(tick);
    }

    if (reduced) {
        renderBackground(performance.now());
        window.addEventListener("resize", () => renderBackground(performance.now()));
        return;
    }

    window.addEventListener("pointermove", (e) => {
        mouse.tx = e.clientX / w - 0.5;
        mouse.ty = e.clientY / h - 0.5;
    }, { passive: true });

    t0 = performance.now();
    last = t0;
    nextMeteor = t0 + rand(4000, 9000);
    wake();

    if (!sessionStorage.getItem("seen")) {
        sessionStorage.setItem("seen", "1");
        setTimeout(welcome, 550);
    }
})();
