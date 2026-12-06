// Kitvei Hakodesh page (kitvei-hakodesh.html). script.js wires the theme, language, menu and
// dialogs; this file shows the wide screenshots.
//
// Every picture exists per language and theme: images/kitvei-wide/<he|en>/<light|dark>/<name>.webp
// (made by .github/workflows/kitvei-screenshots.yml). A feature names its picture in data-shot;
// those marked data-reel also run in the hero window, in page order.
(function kitveiPage() {
    const root = document.documentElement;
    const english = () => root.lang.startsWith('en');
    const shotSrc = name =>
        `images/kitvei-wide/${english() ? 'en' : 'he'}/${root.classList.contains('dark') ? 'dark' : 'light'}/${name}.webp`;
    const titleOf = section => (english() ? section.dataset.titleEn : section.querySelector('h2')?.textContent) || '';

    const features = [...document.querySelectorAll('.k-feature[data-shot]')];

    // Feature pictures: the set for the page language and theme; a picture that is missing
    // hides its feature rather than leave an empty frame.
    function paintFeatures() {
        for (const section of features) {
            const img = section.querySelector('.k-shot img');
            if (!img) continue;
            img.onerror = () => { section.hidden = true; };
            img.onload = () => { section.hidden = false; };
            img.src = shotSrc(section.dataset.shot);
        }
    }
    paintFeatures();

    // Pictures rise in as they scroll into view.
    const shots = document.querySelectorAll('.k-shot');
    if ('IntersectionObserver' in window) {
        const seen = new IntersectionObserver(entries => entries.forEach(e => {
            if (e.isIntersecting) { e.target.classList.add('is-visible'); seen.unobserve(e.target); }
        }), { rootMargin: '0px 0px -10% 0px' });
        shots.forEach(s => seen.observe(s));
    } else {
        shots.forEach(s => s.classList.add('is-visible'));
    }

    // Zoom: a click on any picture shows it at full size; a click anywhere or Esc closes it.
    const zoom = document.getElementById('k-zoom');
    const zoomImg = zoom?.querySelector('img');
    document.addEventListener('click', e => {
        const img = e.target.closest('.k-shot img, .k-window__view img');
        if (!img || !zoom) return;
        zoomImg.src = img.currentSrc || img.src;
        zoomImg.alt = img.alt;
        zoom.showModal();
    });
    zoom?.addEventListener('click', () => zoom.close());

    // Hero reel: the data-reel features in turn, each for SLIDE_MS; hover pauses, tabs jump.
    const SLIDE_MS = 5000;
    const reel = document.querySelector('[data-k-reel]');
    const slides = features.filter(s => s.hasAttribute('data-reel'));
    if (!reel || slides.length === 0) return;
    const image = reel.querySelector('.k-window__view img');
    const title = reel.querySelector('.k-window__title');
    const tabs = reel.querySelector('.k-reel__tabs');
    const motionOk = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    reel.style.setProperty('--slide-ms', SLIDE_MS + 'ms');

    const buttons = slides.map((section, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.setAttribute('role', 'tab');
        b.addEventListener('click', () => go(i));
        tabs.appendChild(b);
        return b;
    });

    let current = 0;
    let timer = null;

    function render(animate) {
        const section = slides[current];
        image.src = shotSrc(section.dataset.shot);
        image.alt = titleOf(section);
        title.textContent = `${english() ? 'Kitvei Hakodesh' : 'כתבי הקודש'} — ${titleOf(section)}`;
        buttons.forEach((b, i) => {
            b.textContent = titleOf(slides[i]);
            b.classList.remove('is-current');
            b.setAttribute('aria-selected', String(i === current));
        });
        void buttons[current].offsetWidth; // restart the fill
        buttons[current].classList.add('is-current');
        if (animate && motionOk) {
            image.classList.remove('is-entering');
            void image.offsetWidth;
            image.classList.add('is-entering');
        }
    }

    function go(index) {
        current = index;
        render(true);
        restart();
    }

    function restart() {
        clearTimeout(timer);
        if (motionOk && !reel.matches(':hover')) timer = setTimeout(() => go((current + 1) % slides.length), SLIDE_MS);
    }

    // A slide whose picture is missing leaves the reel too.
    image.addEventListener('error', () => {
        buttons[current].hidden = true;
        if (buttons.some(b => !b.hidden)) {
            let next = current;
            do next = (next + 1) % slides.length; while (buttons[next].hidden);
            go(next);
        }
    });

    reel.addEventListener('mouseenter', () => { clearTimeout(timer); reel.classList.add('is-paused'); });
    reel.addEventListener('mouseleave', () => { reel.classList.remove('is-paused'); restart(); });

    // Theme or language switch: the matching pictures and words at once.
    new MutationObserver(() => { paintFeatures(); render(false); })
        .observe(root, { attributes: true, attributeFilter: ['class', 'lang'] });

    render(false);
    restart();
})();
