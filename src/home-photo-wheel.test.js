// The Home photo box only takes the wheel once the pointer has settled on it (fb-1798007433925). Clock is faked.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../public/components/HomeView.js'), 'utf8');

function setup() {
  let HomeView; const clock = { t: 1000000 };
  vm.runInNewContext(source, {
    Date: { now: () => clock.t },
    HTMLElement: class {},
    customElements: { define: (name, cls) => { HomeView = cls; } },
  });
  const home = new HomeView();
  home.photos = [1, 2, 3];
  home.photoAt = 0;
  home.drawPhoto = () => {};
  home.startPhotoTimer = () => {};
  // Sends one wheel event; returns true if the page was stopped from scrolling.
  const wheel = () => { let stopped = false; home.wheelPhoto({ deltaY: 100, preventDefault() { stopped = true; } }); return stopped; };
  return { home, clock, wheel };
}

test('the page keeps scrolling until the pointer has rested 400 ms and the wheel paused 250 ms', () => {
  const { home, clock, wheel } = setup();
  home.enterPhoto();
  clock.t += 100; assert.strictEqual(wheel(), false);
  clock.t += 200; assert.strictEqual(wheel(), false);   // 300 ms in
  clock.t += 200; assert.strictEqual(wheel(), false);   // 500 ms in, but the wheel was moving 200 ms ago
  assert.strictEqual(home.photoAt, 0);
  clock.t += 300; assert.strictEqual(wheel(), true);    // paused long enough
  assert.strictEqual(home.photoAt, 1);
});

test('once switched over, a continuing swipe keeps flipping', () => {
  const { home, clock, wheel } = setup();
  home.enterPhoto();
  clock.t += 1000; assert.strictEqual(wheel(), true);
  clock.t += 50; assert.strictEqual(wheel(), true);
});

test('a scroll already in motion carries through the box', () => {
  const { home, clock, wheel } = setup();
  clock.t += 10; wheel();
  home.enterPhoto();
  for (let i = 0; i < 30; i++) { clock.t += 100; assert.strictEqual(wheel(), false); }
  assert.strictEqual(home.photoAt, 0);
});

test('leaving goes back to page scrolling at once, and re-entering waits again', () => {
  const { home, clock, wheel } = setup();
  home.enterPhoto();
  clock.t += 1000; assert.strictEqual(wheel(), true);
  home.leavePhoto();
  clock.t += 1000; assert.strictEqual(wheel(), false);
  home.enterPhoto();
  clock.t += 100; assert.strictEqual(wheel(), false);
  clock.t += 1000; assert.strictEqual(wheel(), true);
});
