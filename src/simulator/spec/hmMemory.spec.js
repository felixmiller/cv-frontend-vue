import { setup } from '../src/setup';
import load from '../src/data/load';
import { backUp } from '../src/data/backupCircuit';
import { play } from '../src/engine';
import Input from '../src/modules/Input';
import HmROM from '../src/sequential/HmROM';
import HmRAM from '../src/sequential/HmRAM';
import { createPinia, setActivePinia } from 'pinia';
import { mount } from '@vue/test-utils';
import { createRouter, createWebHistory } from 'vue-router';
import i18n from '#/locales/i18n';
import { routes } from '#/router';
import vuetify from '#/plugins/vuetify';
import simulator from '#/pages/simulator.vue';

vi.mock('codemirror', async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...actual,
        fromTextArea: vi.fn(() => ({ setValue: () => { } })),
    };
});

vi.mock('codemirror-editor-vue3', () => ({
    defineSimpleMode: vi.fn(),
}));

let nextId = 93000000001;

// Wraps one scope into a project and loads it, returns the loaded scope
function loadScope(scope) {
    const id = nextId++;
    load({
        name: 'mem',
        timePeriod: 500,
        clockEnabled: false,
        focussedCircuit: id,
        orderedTabs: [String(id)],
        scopes: [{ layout: { width: 100, height: 40, title_x: 50, title_y: 13, titleEnabled: true }, ...scope, id, name: `mem${id}` }],
    });
    return globalScope;
}

// Input element left of the pin on the same row, so the wire is straight
function drive(scope, pin, state = 0) {
    const inp = new Input(pin.absX() - 100 - pin.bitWidth * 10, pin.absY(), scope, 'RIGHT', pin.bitWidth);
    inp.output1.connect(pin);
    inp.state = state;
    return inp;
}

// Address inputs are ordered MSB first, top to bottom
function setAddr(scope, inputs, addr) {
    inputs.forEach((inp, i) => { inp.state = (addr >> (inputs.length - 1 - i)) & 1; });
    play(scope);
}

const readOut = (m) => m.doutNodes.reduce((acc, n) => (acc << 1) | n.value, 0);
const pos = (n) => [n.leftx, n.lefty];
const byY = (a, b) => a.y - b.y;

describe('HM memory elements', () => {
    beforeAll(async () => {
        const pinia = createPinia();
        setActivePinia(pinia);
        const router = createRouter({ history: createWebHistory(), routes });
        const elem = document.createElement('div');
        document.body.appendChild(elem);
        global.document.createRange = vi.fn(() => ({
            setEnd: vi.fn(),
            setStart: vi.fn(),
            getBoundingClientRect: vi.fn(() => ({ x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 })),
            getClientRects: vi.fn(() => ({ item: vi.fn(() => null), length: 0, [Symbol.iterator]: vi.fn(() => []) })),
        }));
        global.globalScope = global.globalScope || {};
        mount(simulator, { global: { plugins: [pinia, router, i18n, vuetify] }, attachTo: elem });
        setup();
    });

    test('ROM: save and load keep configuration, contents and wires', () => {
        // 2x2 bit multiplication table, as in the dsw_mem_comb exercise
        const data = [0, 0, 0, 0, 0, 1, 2, 3, 0, 2, 4, 6, 0, 3, 6, 9];
        let scope = loadScope({ allNodes: [], nodes: [] });
        let m = new HmROM(200, 0, scope, 4, 4, data.slice());
        let addr = m.addrNodes.map((n) => drive(scope, n));
        setAddr(scope, addr, 7);
        expect(readOut(m)).toBe(3);

        const saved = backUp(scope);
        expect(saved.HmROM[0].customData.constructorParamaters)
            .toEqual([4, 4, data, false, false, false, 'high', 'pushpull']);
        const before = m.nodeList.map(pos);

        scope = loadScope(saved);
        m = scope.HmROM[0];
        expect(m.addressWidth).toBe(4);
        expect(m.dataWidth).toBe(4);
        expect(m.data).toEqual(data);
        expect(m.nodeList.map(pos).sort()).toEqual(before.sort());
        for (const n of m.addrNodes) expect(n.connections).toHaveLength(1);
        addr = scope.Input.slice().sort(byY);
        setAddr(scope, addr, 14);
        expect(readOut(m)).toBe(6);
        setAddr(scope, addr, 15);
        expect(readOut(m)).toBe(9);
    });

    test('RAM: save and load keep contents and options, volatile RAM starts cleared', () => {
        let scope = loadScope({ allNodes: [], nodes: [] });
        new HmRAM(200, 0, scope, 2, 4, [1, 2, 3, 4], true, true, false, 'low', 'tristate');
        // A volatile RAM clears its contents on every construction, so fill it afterwards
        new HmRAM(500, 0, scope, 2, 4, null, false, false, false, 'high', 'pushpull', true).data = [5, 6, 7, 8];
        const saved = backUp(scope);
        expect(saved.HmRAM.map((r) => r.customData.constructorParamaters)).toEqual([
            [2, 4, [1, 2, 3, 4], true, true, false, 'low', 'tristate', false],
            [2, 4, [5, 6, 7, 8], false, false, false, 'high', 'pushpull', true],
        ]);

        scope = loadScope(saved);
        const [a, b] = scope.HmRAM.slice().sort((p, q) => p.x - q.x);
        expect(a.data).toEqual([1, 2, 3, 4]);
        expect([a.hasEnable, a.isSynchronous, a.enablePolarity, a.outputType, a.isVolatile])
            .toEqual([true, true, 'low', 'tristate', false]);
        expect(b.isVolatile).toBe(true);
        expect(b.data).toEqual([0, 0, 0, 0]);
    });

    test('property changes rebuild the element with the new configuration', () => {
        const scope = loadScope({ allNodes: [], nodes: [] });
        const rom = new HmROM(200, 0, scope, 2, 4, [1, 2, 3, 4]);
        const rom2 = rom.setAddressWidth(3);
        expect([rom2.addressWidth, rom2.dataWidth, rom2.numRows]).toEqual([3, 4, 8]);
        expect(rom2.data).toEqual([1, 2, 3, 4, 0, 0, 0, 0]);
        expect(rom2.addrNodes).toHaveLength(3);

        const ram = new HmRAM(500, 0, scope, 2, 4, [1, 2, 3, 4], false, true, false, 'low', 'tristate');
        const ram2 = ram.setDataWidth(2);
        expect([ram2.addressWidth, ram2.dataWidth, ram2.isSynchronous, ram2.enablePolarity, ram2.outputType, ram2.isVolatile])
            .toEqual([2, 2, true, 'low', 'tristate', false]);
        expect(ram2.data).toEqual([1, 2, 3, 0]);
        expect(ram2.dinNodes).toHaveLength(2);
    });
});
