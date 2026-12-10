import { callPlaceLabel, subCountiesForCounty, wardsForSubCounty } from './callBook';

const locations = [
  {
    county: 'Kiambu',
    sub_counties: ['Kiambu Town'],
    wards_by_sub_county: { 'Kiambu Town': ['Ndumberi'] },
  },
  {
    county: 'Nairobi',
    sub_counties: ['Kasarani', 'Westlands'],
    wards_by_sub_county: {
      Kasarani: ['Mwiki'],
      Westlands: ['Kangemi', 'Parklands'],
    },
  },
];

describe('call book place filter helpers', () => {
  test('unit: sub-counties follow the chosen county, ignoring case', () => {
    expect(subCountiesForCounty(locations, 'nairobi')).toEqual(['Kasarani', 'Westlands']);
    expect(subCountiesForCounty(locations, 'KIAMBU')).toEqual(['Kiambu Town']);
  });

  test('unit: a blank, unknown, or missing county gives no sub-counties', () => {
    expect(subCountiesForCounty(locations, '')).toEqual([]);
    expect(subCountiesForCounty(locations, '   ')).toEqual([]);
    expect(subCountiesForCounty(locations, 'Mombasa')).toEqual([]);
    expect(subCountiesForCounty(undefined, 'Nairobi')).toEqual([]);
    expect(subCountiesForCounty(null, 'Nairobi')).toEqual([]);
  });

  test('corrected: a county with only blank sub-counties yields no empty choice', () => {
    expect(subCountiesForCounty([{ county: 'Mombasa', sub_counties: [] }], 'Mombasa')).toEqual([]);
    expect(subCountiesForCounty([{ county: 'Mombasa', sub_counties: ['  ', ''] }], 'Mombasa')).toEqual([]);
  });

  test('unit: place label joins the chosen county, sub-county, and ward', () => {
    expect(callPlaceLabel('Nairobi', 'Westlands', 'Parklands')).toBe('Nairobi · Westlands · Parklands');
    expect(callPlaceLabel('Nairobi', 'Westlands')).toBe('Nairobi · Westlands');
    expect(callPlaceLabel('Nairobi', '')).toBe('Nairobi');
    expect(callPlaceLabel('  Nairobi  ')).toBe('Nairobi');
    expect(callPlaceLabel('', '')).toBe('');
  });

  test('unit: wards follow the chosen county and sub-county, ignoring case', () => {
    expect(wardsForSubCounty(locations, 'nairobi', 'westlands')).toEqual(['Kangemi', 'Parklands']);
    expect(wardsForSubCounty(locations, 'KIAMBU', 'kiambu town')).toEqual(['Ndumberi']);
    expect(wardsForSubCounty(locations, 'Nairobi', '')).toEqual([]);
    expect(wardsForSubCounty(locations, '', 'Westlands')).toEqual([]);
    expect(wardsForSubCounty(locations, 'Nairobi', 'Unknown')).toEqual([]);
  });

  test('security: place helpers never return a phone number', () => {
    const withPhone = [{ county: 'Nairobi', sub_counties: ['Westlands'], phone: '0718100001' }];
    expect(JSON.stringify(subCountiesForCounty(withPhone, 'Nairobi'))).not.toMatch(/0718/);
    expect(callPlaceLabel('Nairobi', 'Westlands')).not.toMatch(/\d{5,}/);
  });

  test('stress: a hundred counties each resolve to their own sub-county', () => {
    const many = Array.from({ length: 100 }, (_, index) => ({
      county: `County ${index}`,
      sub_counties: [`Sub ${index}`],
    }));
    for (let index = 0; index < 100; index += 1) {
      expect(subCountiesForCounty(many, `county ${index}`)).toEqual([`Sub ${index}`]);
    }
  });

  test('stress: at most one hundred sub-counties are returned', () => {
    const subs = Array.from({ length: 150 }, (_, index) => `Sub ${index}`);
    expect(subCountiesForCounty([{ county: 'Big', sub_counties: subs }], 'Big')).toHaveLength(100);
  });
});
