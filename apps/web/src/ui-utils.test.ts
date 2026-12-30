import {describe,it,expect} from 'vitest';
import {alertLabel,alertFields,handoutCsv,safeAlertDetails} from './ui-utils';
it('renders redacted destinations and strips secrets from legacy URL diagnostics',()=>{
 expect(alertFields({destination:'https://example.com'})).toEqual([{label:'Địa chỉ',value:'https://example.com'}]);
 expect(safeAlertDetails({url:'https://user:password@example.com/private?token=secret#secret'})).toEqual({url:'https://example.com'});
});
describe('alert presentation',()=>{it('translates known events and safely identifies unknown events',()=>{expect(alertLabel('navigation.blocked')).toBe('Đã chặn truy cập ngoài danh sách');expect(alertLabel('unexpected')).toBe('Sự kiện cần kiểm tra')});it('extracts readable fields without exposing arbitrary details',()=>{expect(alertFields({url:'https://example.com',name:'editor',eventId:'secret'})).toEqual([{label:'Địa chỉ',value:'https://example.com'},{label:'Ứng dụng',value:'editor'}])})});
describe('credential handout',()=>{it('quotes CSV and prevents spreadsheet formulas in all user fields',()=>{const result=handoutCsv([{id:'1',role:'student',username:'=formula',displayName:'"An, A"',handle:' +cmd',seat:'@test'}]);expect(result).toContain('"""An, A"""');expect(result).toContain('"\'=formula"');expect(result).toContain('"\' +cmd"');expect(result).toContain('"\'@test"');expect(result).toContain('"123"')})});
