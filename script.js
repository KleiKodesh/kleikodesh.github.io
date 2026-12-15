// The site script (index.html, kitvei-hakodesh.html).
// The saved theme is applied by a tiny inline script in each page's <head> (no flash);
// this file only wires the buttons.

const root = document.documentElement;

// Theme toggle: remembers the choice; with none saved the page follows the system, also
// when the system switches between light and dark while the page is open.
document.getElementById('themeToggle')?.addEventListener('click', () => {
    const dark = root.classList.toggle('dark');
    try { localStorage.setItem('theme', dark ? 'dark' : 'light'); } catch { /* storage blocked */ }
});
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
systemDark.addEventListener('change', e => {
    let saved = null;
    try { saved = localStorage.getItem('theme'); } catch { /* storage blocked */ }
    if (!saved) root.classList.toggle('dark', e.matches);
});

// Language: Hebrew (default, right to left) or English (left to right), like the installer.
// Every translatable element carries its English beside the Hebrew: data-en for its content,
// data-en-title / data-en-aria-label / data-en-placeholder for attributes. The Hebrew is
// kept on first switch (data-he*), so switching back restores it exactly. The saved choice
// sets lang/dir in the <head> before the first paint; the texts are swapped here.
const isEnglish = () => root.lang === 'en';
const t = (he, en) => (isEnglish() ? en : he);
const TRANSLATED_ATTRIBUTES = ['title', 'aria-label', 'placeholder', 'alt'];

function applyLanguage(english) {
    root.lang = english ? 'en' : 'he';
    root.dir = english ? 'ltr' : 'rtl';
    document.querySelectorAll('[data-en]').forEach(el => {
        if (el.dataset.he === undefined) el.dataset.he = el.innerHTML;
        el.innerHTML = english ? el.dataset.en : el.dataset.he;
    });
    for (const attribute of TRANSLATED_ATTRIBUTES) {
        document.querySelectorAll(`[data-en-${attribute}]`).forEach(el => {
            const saved = `data-he-${attribute}`;
            if (!el.hasAttribute(saved)) el.setAttribute(saved, el.getAttribute(attribute) ?? '');
            el.setAttribute(attribute, el.getAttribute(english ? `data-en-${attribute}` : saved));
        });
    }
    const formLanguage = document.querySelector('#contact [name=_language]');
    if (formLanguage) formLanguage.value = root.lang;
}

if (isEnglish()) applyLanguage(true);
document.getElementById('langToggle')?.addEventListener('click', () => {
    const english = !isEnglish();
    applyLanguage(english);
    try { localStorage.setItem('lang', english ? 'en' : 'he'); } catch { /* storage blocked */ }
});

// Narrow screens: the nav folds into a menu button.
const menuBtn = document.getElementById('menuToggle');
const nav = document.getElementById('nav');

function setMenuOpen(open) {
    nav?.classList.toggle('open', open);
    menuBtn?.setAttribute('aria-expanded', String(open));
}

menuBtn?.addEventListener('click', () => setMenuOpen(!nav.classList.contains('open')));
nav?.querySelectorAll('a').forEach(link => link.addEventListener('click', () => setMenuOpen(false)));

// The download button's URL is static, in index.html — a full versioned link to the
// installer, marked data-download-button="main". The sync-download-link workflow rewrites
// it after every release, once it has confirmed the new asset downloads.
//
// It is deliberately NOT resolved in JS. There used to be code here that fetched the
// release from the GitHub API and set the href at load time; it broke the button for
// exactly the users it was meant to serve — content filters (NetFree/Rimon) block
// api.github.com, and shared institutional IPs exhaust the 60 req/hr anonymous rate
// limit — while masking any mistake in the static href from everyone else, since a
// working API call overwrote it before anyone could notice.
//
// So: don't reintroduce a runtime lookup here. If the link is stale, the release
// workflow is the thing to fix.
//
// The workflow rewrites only that one button, so any other download button on the page
// (data-download-copy) takes its href from it — one source of truth, nothing fetched.
const mainDownload = document.querySelector('[data-download-button="main"]');
if (mainDownload) {
    document.querySelectorAll('[data-download-copy]').forEach(a => { a.href = mainDownload.href; });
}

// Hero reel - show and tell. Every picture in the hidden #slides is shown in turn beside
// the hero; the hero text says what it shows (alt / data-title-en = title, data-desc /
// data-desc-en = description, by page language) and
// the part it belongs to (data-part) lights up. Each picture holds for SLIDE_MS; the
// current dot fills up meanwhile. Hovering pauses; dots and parts jump.
// The movie: a reel with data-movie="<dir>" plays a recorded walk through the app
// (tools/kitvei-shots/movie.mjs) as moving pictures: <dir>/<he|en>-<light|dark>/<i>.webp, one
// animated WebP per chapter of <dir>/<lang>-<theme>.json ([{ shot, t }], times in seconds of film).
// A subtitle names the chapter, its part lights up, a bar shows the place; parts and the bar jump.
(function startMovie() {
    const reel = document.querySelector('[data-reel][data-movie]');
    if (!reel) return startReel();
    const dir = reel.dataset.movie;
    const SPEED = 1.25;   // the pictures already run at this speed (tools/kitvei-shots/anim.mjs)
    const pictures = [...document.querySelectorAll('#slides img')];
    const byShot = new Map(pictures.map(p => [p.dataset.shot, p]));
    const frame = reel.querySelector('.reel__frame');
    const image = frame.querySelector('img');
    const dots = reel.querySelector('.reel__dots');
    const parts = [...document.querySelectorAll('.parts [data-part]')];
    const motionOk = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const titleOf = picture => t(picture.alt, picture.dataset.titleEn || picture.alt);
    const variant = () => `${dir}/${root.lang.startsWith('en') ? 'en' : 'he'}-${root.classList.contains('dark') ? 'dark' : 'light'}`;

    const caption = document.createElement('div');
    caption.className = 'reel__caption';
    caption.setAttribute('aria-live', 'polite');
    const playButton = document.createElement('button');
    playButton.type = 'button';
    playButton.className = 'reel__play';
    const bar = document.createElement('div');
    bar.className = 'reel__bar';
    const fill = document.createElement('div');
    fill.className = 'reel__fill';
    bar.appendChild(fill);

    let base = '', chapters = [], total = 0;   // chapters: { i, shot, start, length } in seconds on screen
    let current = -1, startedAt = 0, offset = 0, paused = true, timer = 0, url = '';
    const blobs = new Map();
    const fetchChapter = c => {
        const key = `${base}/${c.i}.webp`;
        if (!blobs.has(key)) blobs.set(key, fetch(key).then(r => { if (!r.ok) throw new Error(key); return r.blob(); }));
        return blobs.get(key);
    };

    function caption_(index) {
        const picture = byShot.get(chapters[index].shot);
        if (!picture) return;
        caption.classList.remove('is-shown');
        setTimeout(() => { caption.textContent = titleOf(picture); caption.classList.add('is-shown'); }, motionOk ? 180 : 0);
        parts.forEach(p => p.classList.toggle('is-current', p.dataset.part === picture.dataset.part));
    }
    // Shows chapter index from its start (a fresh picture URL restarts the animation).
    async function go(index) {
        clearTimeout(timer);
        index = (index + chapters.length) % chapters.length;
        const c = chapters[index];
        const blob = await fetchChapter(c).catch(() => null);
        if (chapters[index] !== c) return;
        if (index !== current && byShot.get(c.shot) !== byShot.get(chapters[current]?.shot)) caption_(index);
        current = index;
        if (url) URL.revokeObjectURL(url);
        url = blob ? URL.createObjectURL(blob) : '';
        if (url) { image.src = url; if (paused) image.decode().then(freeze, () => {}); }
        startedAt = performance.now(); offset = 0;
        fetchChapter(chapters[(index + 1) % chapters.length]).catch(() => {});
        if (!paused) timer = setTimeout(() => go(index + 1), c.length * 1000);
    }
    const now = () => current < 0 ? 0 : chapters[current].start + (paused ? offset : offset + (performance.now() - startedAt) / 1000);
    function setPaused(p) {
        paused = p;
        reel.classList.toggle('is-paused', p);
        playButton.hidden = !p;
        playButton.setAttribute('aria-label', t('הפעלה', 'Play'));
    }
    // Playing again starts the chapter over (an animated picture cannot resume midway).
    function play() { setPaused(false); go(current < 0 ? 0 : current); }
    // Pausing freezes the picture where it is (its current frame, drawn once).
    const freeze = () => {
        if (!image.naturalWidth) return;
        const c = document.createElement('canvas');
        c.width = image.naturalWidth; c.height = image.naturalHeight;
        c.getContext('2d').drawImage(image, 0, 0);
        image.src = c.toDataURL('image/jpeg', 0.9);
    };
    function pause() { clearTimeout(timer); offset = (performance.now() - startedAt) / 1000; setPaused(true); freeze(); }
    const chapterAt = time => { let i = 0; while (i + 1 < chapters.length && chapters[i + 1].start <= time + 0.05) i++; return i; };

    function buildTicks() {
        bar.querySelectorAll('.reel__tick').forEach(n => n.remove());
        chapters.forEach((c, i) => {
            if (!i || byShot.get(c.shot) === byShot.get(chapters[i - 1].shot)) return;
            const tick = document.createElement('span');
            tick.className = 'reel__tick';
            tick.style.insetInlineStart = (100 * c.start / total) + '%';
            bar.appendChild(tick);
        });
    }
    bar.addEventListener('click', e => {
        const r = bar.getBoundingClientRect();
        const k = root.dir === 'rtl' ? (r.right - e.clientX) / r.width : (e.clientX - r.left) / r.width;
        setPaused(false); go(chapterAt(Math.max(0, Math.min(1, k)) * total));
    });
    const tickBar = () => { if (total) fill.style.width = (100 * Math.min(1, now() / total)) + '%'; requestAnimationFrame(tickBar); };

    async function load() {
        const next = variant();
        if (next === base) { const i = current; current = -1; if (i >= 0) { caption_(i); current = i; } return; }
        const response = await fetch(next + '.json');
        if (!response.ok) return;
        const list = await response.json();
        const keepShot = chapters[current]?.shot;
        base = next; blobs.clear();
        chapters = list.map((c, i) => ({ i, shot: c.shot, t: c.t, end: i + 1 < list.length ? list[i + 1].t : null }))
            .filter(c => c.end === null || c.end - c.t >= 0.2);
        // the last chapter's length comes from the picture's own end: assume the walk's last step is short
        chapters.forEach(c => { c.length = ((c.end ?? c.t + 6) - c.t) / SPEED; });
        total = 0; chapters.forEach(c => { c.start = total; total += c.length; });
        buildTicks();
        const i = keepShot ? Math.max(0, chapters.findIndex(c => c.shot === keepShot)) : 0;
        current = -1;
        await go(i);
    }

    image.addEventListener('click', () => (paused ? play() : pause()));
    playButton.addEventListener('click', play);
    parts.forEach(part => part.addEventListener('click', () => {
        const i = chapters.findIndex(c => byShot.get(c.shot)?.dataset.part === part.dataset.part);
        if (i >= 0) { setPaused(false); go(i); }
    }));
    document.addEventListener('visibilitychange', () => { if (document.hidden && !paused) pause(); });

    dots.hidden = true;
    document.body.classList.add('has-movie');
    frame.append(caption, playButton);
    dots.after(bar);
    setPaused(!motionOk);
    load().then(() => {
        requestAnimationFrame(tickBar);
        new MutationObserver(() => load()).observe(root, { attributes: true, attributeFilter: ['class', 'lang'] });
    });
})();

function startReel() {
    const SLIDE_MS = 6000;
    const OUT_MS = 300;

    const reel = document.querySelector('[data-reel]');
    const pictures = [...document.querySelectorAll('#slides img')];
    if (!reel || pictures.length === 0) return;

    const frame = reel.querySelector('.reel__frame');
    const image = frame.querySelector('img');
    const dots = reel.querySelector('.reel__dots');
    const tell = document.querySelector('.tell');
    const tellTitle = tell?.querySelector('.tell__title');
    const tellText = tell?.querySelector('.tell__text');
    const parts = [...document.querySelectorAll('.parts [data-part]')];
    const motionOk = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const titleOf = picture => t(picture.alt, picture.dataset.titleEn || picture.alt);
    const descOf = picture => t(picture.dataset.desc || '', picture.dataset.descEn || picture.dataset.desc || '');

    reel.style.setProperty('--slide-ms', SLIDE_MS + 'ms');
    pictures.forEach((_, i) => {
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.setAttribute('aria-label', titleOf(pictures[i]));
        dot.addEventListener('click', () => go(i));
        dots.appendChild(dot);
    });

    let current = -1;
    let timer = null;

    // Every picture exists per language and theme: <dir>/<he|en>/<light|dark>/<name>.<ext>;
    // images/shots and png unless the reel names others (data-shot-dir / data-shot-ext).
    const shotDir = reel.dataset.shotDir || 'images/shots';
    const shotExt = reel.dataset.shotExt || 'png';
    function shotSrc(picture) {
        const lang = root.lang.startsWith('en') ? 'en' : 'he';
        const theme = root.classList.contains('dark') ? 'dark' : 'light';
        return `${shotDir}/${lang}/${theme}/${picture.dataset.shot}.${shotExt}`;
    }

    // The theme or language toggle flips <html class="dark"> / lang: show the matching
    // picture and text at once.
    new MutationObserver(() => {
        if (current < 0) return;
        const picture = pictures[current];
        image.src = shotSrc(picture);
        image.alt = titleOf(picture);
        if (tellTitle) tellTitle.textContent = titleOf(picture);
        if (tellText) tellText.textContent = descOf(picture);
        [...dots.children].forEach((dot, i) => dot.setAttribute('aria-label', titleOf(pictures[i])));
    }).observe(root, { attributes: true, attributeFilter: ['class', 'lang'] });

    // animate = false for the first picture: the page loads instantly, with no entrance motion.
    function render(index, animate = true) {
        const picture = pictures[index];
        image.src = shotSrc(picture);
        image.alt = titleOf(picture);
        if (tellTitle) tellTitle.textContent = titleOf(picture);
        if (tellText) tellText.textContent = descOf(picture);
        parts.forEach(p => p.classList.toggle('is-current', p.dataset.part === picture.dataset.part));
        [...dots.children].forEach((dot, i) => dot.classList.toggle('is-current', i === index));
        // Restart the entrance animations for the new picture; the dot's fill always runs.
        for (const el of animate ? [frame, tell, dots] : [dots]) {
            el?.classList.remove('is-entering');
            void el?.offsetWidth;
            el?.classList.add('is-entering');
        }
    }

    function go(index) {
        if (index === current) return;
        const first = current === -1;
        current = index;
        if (first || !motionOk) {
            render(index, !first);
        } else {
            frame.classList.add('is-leaving');
            tell?.classList.add('is-leaving');
            setTimeout(() => {
                frame.classList.remove('is-leaving');
                tell?.classList.remove('is-leaving');
                render(index);
            }, OUT_MS);
        }
        restart();
    }

    function restart() {
        clearTimeout(timer);
        if (motionOk && !reel.matches(':hover')) timer = setTimeout(() => go((current + 1) % pictures.length), SLIDE_MS);
    }

    parts.forEach(part => part.addEventListener('click', () => {
        const first = pictures.findIndex(p => p.dataset.part === part.dataset.part);
        if (first >= 0) go(first);
    }));
    reel.addEventListener('mouseenter', () => { clearTimeout(timer); reel.classList.add('is-paused'); });
    reel.addEventListener('mouseleave', () => { reel.classList.remove('is-paused'); restart(); });

    // A picture that fails to load is skipped, never shown broken.
    let failed = 0;
    image.addEventListener('load', () => { failed = 0; });
    image.addEventListener('error', () => {
        if (++failed < pictures.length) go((current + 1) % pictures.length);
    });

    go(0);
}

// Download window: [data-open-download] opens it; any [data-close-dialog], Esc or a click
// on the backdrop closes it. Picking an option closes it too.
(function downloadDialog() {
    const dialog = document.getElementById('download-options');
    if (!dialog) return;
    document.querySelectorAll('[data-open-download]').forEach(b => b.addEventListener('click', () => dialog.showModal()));
    dialog.querySelectorAll('[data-close-dialog]').forEach(b => b.addEventListener('click', () => dialog.close()));
    dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
    // A download closes the window - except the library, whose files are clicked one by one.
    dialog.querySelectorAll('a.download-option').forEach(a => a.addEventListener('click', () => dialog.close()));
})();

// Contact window: [data-open-contact] opens it; the close button, Esc or a click on the
// backdrop closes it.
(function contactDialog() {
    const dialog = document.getElementById('contact');
    if (!dialog) return;
    // Delegated: a language switch rebuilds links inside translated text (the star popup's).
    document.addEventListener('click', e => {
        if (!e.target.closest('[data-open-contact]')) return;
        e.preventDefault();
        dialog.showModal();
    });
    dialog.querySelector('[data-close-contact]')?.addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });

    // Send from inside the window (Formspree's JSON API) instead of leaving the site for
    // Formspree's thank-you page; the result is shown in the window.
    const form = dialog.querySelector('form');
    const status = dialog.querySelector('.contact__status');
    const submit = form.querySelector('[type=submit]');
    form.addEventListener('submit', async e => {
        e.preventDefault();
        submit.disabled = true;
        status.textContent = t('שולח…', 'Sending…');
        status.className = 'contact__status';
        try {
            const response = await fetch(form.action, {
                method: 'POST',
                body: new FormData(form),
                headers: { Accept: 'application/json' },
            });
            if (!response.ok) throw new Error(String(response.status));
            form.reset();
            status.textContent = t('ההודעה נשלחה. תודה!', 'Message sent. Thank you!');
            status.classList.add('is-ok');
        } catch {
            status.textContent = t('השליחה נכשלה. נסו שוב מאוחר יותר.', 'Sending failed. Please try again later.');
            status.classList.add('is-error');
        } finally {
            submit.disabled = false;
        }
    });
})();

// What users say: the quotes run along the bottom strip like a train. The track's content is
// duplicated once so a move by half its width loops without a seam; the duration follows
// the width so the speed stays the same in both languages.
(function startTicker() {
    const PIXELS_PER_SECOND = 40;
    const track = document.querySelector('.quotes__track');
    if (!track) return;
    [...track.children].forEach(child => {
        const copy = child.cloneNode(true);
        copy.setAttribute('aria-hidden', 'true');
        track.appendChild(copy);
    });
    const setSpeed = () => track.style.setProperty('--ticker-s', (track.scrollWidth / 2 / PIXELS_PER_SECOND) + 's');
    setSpeed();
    new MutationObserver(setSpeed).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
})();


// Star request: appears 20 s into every visit and closes when its countdown bar ends, or with ✕.
const starPopup = document.getElementById('star-popup');
if (starPopup) {
    const timer = starPopup.querySelector('.star-popup__timer');
    const close = () => { starPopup.hidden = true; };
    // In a background tab both the wait and the countdown hold until the visitor is back.
    const show = () => {
        if (document.hidden) document.addEventListener('visibilitychange', show, { once: true });
        else starPopup.hidden = false;
    };
    setTimeout(show, 20000);
    document.addEventListener('visibilitychange', () => timer.classList.toggle('is-paused', document.hidden));
    timer.addEventListener('animationend', close);
    starPopup.querySelector('.star-popup__close').addEventListener('click', close);
}
