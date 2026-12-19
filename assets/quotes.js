// Quote pairs for the landing page. A new pair appears whenever the season
// changes on the forest clock (the 'forest:season' event from forest/forest.js).
// Usually it is one of the curated pairs below, which belong together; now and
// then it is two quotes picked at random.
(function () {
  'use strict';

  const CURATED_SHARE = 0.8;    // chance of a curated pair rather than a random mix
  const FADE_MS = 700;          // keep in step with the transition in landing.html

  const Q = {
    good:        { text: 'The first ultraintelligent machine is the last invention that man need ever make, provided that the machine is docile enough to tell us how to keep it under control.', by: 'I. J. Good, 1965' },
    kay:         { text: 'The best way to predict the future is to invent it.', by: 'Alan Kay, 1971' },
    turingAhead: { text: 'We can only see a short distance ahead, but we can see plenty there that needs to be done.', by: 'Alan Turing, 1950' },
    turingThink: { text: 'I propose to consider the question, ‘Can machines think?’', by: 'Alan Turing, 1950' },
    vnElephant:  { text: 'With four parameters I can fit an elephant, and with five I can make him wiggle his trunk.', by: 'John von Neumann, as told by Enrico Fermi' },
    vnUsedTo:    { text: 'In mathematics you don’t understand things. You just get used to them.', by: 'John von Neumann' },
    vnSimple:    { text: 'If people do not believe that mathematics is simple, it is only because they do not realize how complicated life is.', by: 'John von Neumann' },
    minskyWays:  { text: 'You don’t understand anything until you learn it more than one way.', by: 'Marvin Minsky' },
    minskyAware: { text: 'No computer has ever been designed that is ever aware of what it’s doing; but most of the time, we aren’t either.', by: 'Marvin Minsky' },
    cash:        { text: 'You build on failure. You use it as a stepping stone.', by: 'Johnny Cash' },
    rick:        { text: 'Sometimes science is more art than science, Morty.', by: 'Rick Sanchez, Rick and Morty' },
    box:         { text: 'All models are wrong, but some are useful.', by: 'George Box' },
    feynCreate:  { text: 'What I cannot create, I do not understand.', by: 'Richard Feynman, 1988' },
    feynFool:    { text: 'The first principle is that you must not fool yourself — and you are the easiest person to fool.', by: 'Richard Feynman, 1974' },
    black:       { text: 'The most fruitful basis for the discovery of a new drug is to start with an old drug.', by: 'Sir James Black' },
    sutton:      { text: '…general methods that leverage computation are ultimately the most effective, and by a large margin.', by: 'Rich Sutton, 2019' },
    dijkstra:    { text: 'The question of whether a computer can think is no more interesting than the question of whether a submarine can swim.', by: 'Edsger Dijkstra' },
    sagan:       { text: 'Extraordinary claims require extraordinary evidence.', by: 'Carl Sagan, 1980' },
  };

  // Pairs that talk to each other; every quote appears in exactly one.
  const CURATED = [
    ['good', 'sutton'],            // self-improving machines, then and now
    ['turingThink', 'dijkstra'],   // Turing's question, and Dijkstra's answer to it
    ['box', 'vnElephant'],         // the use and the abuse of models
    ['feynCreate', 'minskyWays'],  // what it takes to understand something
    ['kay', 'turingAhead'],        // looking ahead
    ['feynFool', 'sagan'],         // rigour against hype
    ['minskyAware', 'vnUsedTo'],   // how little understanding there is, in machines and in us
    ['black', 'cash'],             // old drugs and old failures as starting points
    ['vnSimple', 'rick'],          // simple mathematics, messy life, science as art
  ];
  const KEYS = Object.keys(Q);

  const section = document.querySelector('.quotes');
  if (!section) return;
  const figures = section.querySelectorAll('figure');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  let current = '';
  function choosePair() {
    for (let tries = 0; tries < 20; tries++) {
      let pair;
      if (Math.random() < CURATED_SHARE) {
        pair = CURATED[(Math.random() * CURATED.length) | 0];
      } else {
        const a = KEYS[(Math.random() * KEYS.length) | 0];
        let b = a;
        while (b === a) b = KEYS[(Math.random() * KEYS.length) | 0];
        pair = [a, b];
      }
      if (pair.join() !== current) { current = pair.join(); return pair; }
    }
    return CURATED[0];
  }

  function fill(target, pair) {
    target.querySelectorAll('figure').forEach((fig, i) => {
      fig.querySelector('blockquote').textContent = Q[pair[i]].text;
      fig.querySelector('figcaption').textContent = Q[pair[i]].by;
    });
  }

  function show(pair) {
    if (reduceMotion) { fill(section, pair); return; }
    section.classList.add('fading');
    setTimeout(() => { fill(section, pair); section.classList.remove('fading'); }, FADE_MS);
  }

  // Reserve the height of the tallest pair, so the title and links above never
  // move when a long quote replaces a short one.
  function reserveHeight() {
    const probe = section.cloneNode(true);
    probe.removeAttribute('aria-label');
    probe.setAttribute('aria-hidden', 'true');
    probe.classList.remove('fading');
    Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', left: '0', top: '0',
                                 width: section.getBoundingClientRect().width + 'px', minHeight: '0' });
    section.parentNode.appendChild(probe);
    let tallest = 0;
    // random mixes can put the two longest quotes together
    const [l1, l2] = KEYS.slice().sort((a, b) => Q[b].text.length - Q[a].text.length);
    const pairs = CURATED.concat([[l1, l2], [l2, l1]]);
    for (const pair of pairs) { fill(probe, pair); tallest = Math.max(tallest, probe.offsetHeight); }
    probe.remove();
    section.style.minHeight = tallest + 'px';
  }

  let resizeTimer = 0;
  addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(reserveHeight, 150); });
  (document.fonts ? document.fonts.ready : Promise.resolve()).then(reserveHeight);
  if (document.fonts) document.fonts.addEventListener('loadingdone', reserveHeight);   // a late web font changes line breaks

  fill(section, choosePair());
  document.addEventListener('forest:season', e => { if (!e.detail.first) show(choosePair()); });
})();
