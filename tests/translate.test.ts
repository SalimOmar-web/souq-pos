import { describe, expect, it } from 'vitest';
import { arToEn, latinize } from '../src/core/translate';

describe('Arabic product names → English (offline glossary)', () => {
  const cases: [string, string][] = [
    ['لوز محمص', 'Roasted Almonds'],
    ['كاجو محمص كيس 500 غ', 'Roasted Cashews 500 g Bag'],
    ['كاجو محمص كيس 500غ', 'Roasted Cashews 500 g Bag'],
    ['فستق حلبي مملح', 'Salted Pistachios'],
    ['قهوة عربية بالهيل', 'Arabic Coffee with Cardamom'],
    ['قهوة سعودية شقراء', 'Blonde Saudi Coffee'],
    ['قهوة تركية بالهيل نص كيلو', 'Turkish Coffee with Cardamom ½ kg'],
    ['تمر سكري', 'Sukkari Dates'],
    ['تمر خلاص من القصيم', 'Khalas Dates from Qassim'],
    ['هيل حب', 'Whole Cardamom'],
    ['زعفران 1 غ', 'Saffron 1 g'],
    ['بهارات كبسة', 'Kabsa Spices'],
    ['مكسرات مشكلة', 'Mixed Nuts'],
    ['مكسرات مشكله', 'Mixed Nuts'],
    ['معمول بالتمر', 'Maamoul with Dates'],
    ['لوز وكاجو محمص', 'Roasted Almonds & Cashews'],
    ['منديل', 'Tissues'],
    ['فول سوداني بدون ملح', 'Unsalted Peanuts'],
    ['شوكولاتة بالبندق علبة هدية', 'Chocolate with Hazelnuts Gift Box'],
    ['كمون مطحون', 'Ground Cumin'],
    ['فلفل أسود حب', 'Whole Black Pepper'],
    ['بن برازيلي تحميص متوسط', 'Brazilian Medium Roast Coffee'],
    ['زبيب أفغاني', 'Afghan Raisins'],
    ['لوز كيلو', 'Almonds 1 kg'],
    ['حبة البركة ٢٥٠ جرام', 'Black Seed 250 g'],
  ];
  for (const [ar, en] of cases) it(`${ar} → ${en}`, () => expect(arToEn(ar)).toEqual({ en, unknown: [] }));

  it('words outside the glossary are spelled in Latin letters and reported for online lookup', () => {
    const r = arToEn('قهوة شاجي');
    expect(r.unknown).toEqual(['شاجي']);
    expect(r.en).toBe('Shaji Coffee');
    expect(latinize('منديل')).toBe('Mandeel');
  });
  it('empty input', () => expect(arToEn('  ')).toEqual({ en: '', unknown: [] }));
});
