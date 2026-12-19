import { describe, expect, it } from 'vitest';
import { setup, form, PNG } from './portal-helpers.js';

const PII = ['Secretname', 'Hidden Traders', '9876543210', 'Secret Street', '600099', 'asha@secret', '65000', '51000'];

describe('China Drop & Ship', () => {
  it('creates drop-ship requests, lets the customer update China tracking, and configures the warehouse address', async () => {
    const { call, as, customer, db } = await setup();
    const A = await customer('Asha Secretname', '9876543210', 'Asha Hidden Traders');
    const B = await customer('Bala Other', '9876500000', 'Bala Co');

    // Warehouse address: empty by default, editable by super admin / India admin only.
    const w0 = (await call('sa', 'GET', '/api/settings/china-warehouse')).json().data;
    expect(w0.configured).toBe(false);
    expect((await call('is', 'GET', '/api/settings/china-warehouse')).statusCode).toBe(403);
    expect((await call('cs', 'PUT', '/api/settings/china-warehouse', { chineseAddress: 'x' })).statusCode).toBe(403);
    const cw0 = (await as(A.token, 'GET', '/api/portal/china-warehouse')).json().data;
    expect(cw0).toMatchObject({ configured: false, warehouse: null });
    expect(cw0.markingCode).toMatch(/^SE-[A-Z2-9]{6}$/);
    expect(cw0.notice).toMatch(/share our China warehouse address/);
    expect((await as('', 'GET', '/api/portal/china-warehouse')).statusCode).toBe(401);

    // Create a drop-ship request without a tracking number (seller has not shipped yet).
    const cr = await as(A.token, 'POST', '/api/portal/shipping-requests', { kind: 'CHINA_DROP_SHIP', sourcePlatform: 'Taobao', goods: 'LED strips', quantity: '50', packages: '2',
      weightKg: '12', modePreference: 'BOTH', destCity: 'Chennai', destAddress: '12 Secret Street', destPincode: '600099', customerNote: 'fragile' });
    expect(cr.statusCode).toBe(201);
    const d = cr.json().data, id = d.id as string;
    expect(d).toMatchObject({ kind: 'FREIGHT_ONLY', serviceType: 'CHINA_DROP_SHIP', status: 'SUBMITTED' });
    expect(d.dropShip).toMatchObject({ sourcePlatform: 'Taobao', chinaTrackingNumber: null, modePreference: 'BOTH', markingCode: cw0.markingCode, warehouseConfigured: false, canUpdateTracking: true });
    expect((await as(A.token, 'POST', '/api/portal/shipping-requests', { kind: 'CHINA_DROP_SHIP', sourcePlatform: 'eBay', goods: 'x', destCity: 'Chennai' })).statusCode).toBe(400);
    expect((await as(A.token, 'POST', '/api/portal/shipping-requests', { kind: 'CHINA_DROP_SHIP', goods: 'x', destCity: 'Chennai' })).statusCode).toBe(400);

    // Customer adds the China tracking number later; another customer cannot touch it.
    const up = await as(A.token, 'PATCH', `/api/portal/shipping-requests/${id}/tracking`, { chinaTrackingNumber: 'SF1234567890', chinaCourier: 'SF Express', orderReference: 'TB-99887' });
    expect(up.statusCode).toBe(200);
    expect(up.json().data.dropShip).toMatchObject({ chinaTrackingNumber: 'SF1234567890', chinaCourier: 'SF Express', orderReference: 'TB-99887' });
    expect((await as(B.token, 'PATCH', `/api/portal/shipping-requests/${id}/tracking`, { chinaTrackingNumber: 'X1' })).statusCode).toBe(404);
    expect((await as(A.token, 'PATCH', `/api/portal/shipping-requests/${id}/tracking`, { destCity: 'X' })).statusCode).toBe(400);
    // Standard shipping requests are untouched by the tracking endpoint.
    const std = await as(A.token, 'POST', '/api/portal/shipping-requests', { kind: 'FREIGHT_ONLY', goods: 'Lamps', pickupCity: 'Yiwu', destCity: 'Chennai' });
    expect(std.json().data.serviceType).toBe('STANDARD');
    expect((await as(A.token, 'PATCH', `/api/portal/shipping-requests/${std.json().data.id}/tracking`, { chinaTrackingNumber: 'X1' })).statusCode).toBe(409);

    // Dashboard still counts the drop-ship request as a shipment (same shipping_requests model).
    const dash = (await as(A.token, 'GET', '/api/portal/dashboard')).json().data;
    expect(dash.summary.shipments).toBeGreaterThanOrEqual(2);

    // Super admin / India admin set the warehouse address; customers then see it with their own marking code.
    expect((await call('ia', 'PUT', '/api/settings/china-warehouse', { warehouseName: 'TEST WH', contactName: 'TEST Receiver', chineseAddress: 'TEST 中文地址', englishAddress: 'TEST English address',
      cityProvince: 'TEST City', postalCode: '000000', phone: '000', markingInstructions: 'Write your SE- code on the parcel' })).statusCode).toBe(200);
    const cw1 = (await as(A.token, 'GET', '/api/portal/china-warehouse')).json().data;
    expect(cw1).toMatchObject({ configured: true, notice: null, markingCode: cw0.markingCode });
    expect(cw1.warehouse.chineseAddress).toBe('TEST 中文地址');
    const cwB = (await as(B.token, 'GET', '/api/portal/china-warehouse')).json().data;
    expect(cwB.markingCode).not.toBe(cw0.markingCode);
    expect((await as(A.token, 'GET', `/api/portal/shipping-requests/${id}`)).json().data.dropShip).toMatchObject({ warehouseConfigured: true });
    await db.run("DELETE FROM settings WHERE key = 'china_warehouse_address'");
  });

  it('lets China receive drop-ship parcels but never exposes customer identity, Indian address or prices to China', async () => {
    const { call, as, customer } = await setup();
    const A = await customer('Asha Secretname', '9876543210', 'Asha Hidden Traders');
    const f = form({ kind: 'CHINA_DROP_SHIP', sourcePlatform: 'AliExpress', goods: 'Phone cases', quantity: '100', weightKg: '8', modePreference: 'AIR',
      destCity: 'Chennai', destAddress: '12 Secret Street', destPincode: '600099', customerNote: 'call Asha Secretname 9876543210' }, [{ name: 'order.png', data: PNG, type: 'image/png' }]);
    const cr = await as(A.token, 'POST', '/api/portal/shipping-requests', f.payload, f.headers);
    expect(cr.statusCode).toBe(201);
    const id = cr.json().data.id as string;
    await as(A.token, 'PATCH', `/api/portal/shipping-requests/${id}/tracking`, { chinaTrackingNumber: 'YT55555' });
    await call('is', 'POST', `/api/shipping-requests/${id}/freight-quotes`, { amount: 65000, internalCost: 51000 });

    // China sees the parcel from submission, before any acceptance.
    const list = (await call('cs', 'GET', '/api/china/shipping-requests')).json().data;
    const v = list.find((x: any) => x.id === id);
    expect(v).toMatchObject({ serviceType: 'CHINA_DROP_SHIP', sourcePlatform: 'AliExpress', chinaTrackingNumber: 'YT55555', goods: 'Phone cases', received: false, destCity: null });
    expect(v.warehouseMarkingCode).toMatch(/^SE-/);
    expect(v.files).toHaveLength(1);
    const detail = await call('ca', 'GET', `/api/china/shipping-requests/${id}`);
    expect(detail.statusCode).toBe(200);
    for (const who of ['cs', 'ca']) {
      for (const url of ['/api/china/shipping-requests', `/api/china/shipping-requests/${id}`, '/api/shipping-requests', `/api/shipping-requests/${id}`, '/api/notifications']) {
        const raw = JSON.stringify((await call(who, 'GET', url)).json());
        for (const s of PII) expect(raw, `${who} ${url} leaked ${s}`).not.toContain(s);
        expect(raw).not.toMatch(/"customerId"|"destAddress"|"destPincode"|internalCost|freightQuotes":\[{/);
      }
    }
    const fid = v.files[0].id;
    expect((await call('cs', 'GET', `/api/china/shipping-requests/${id}/files/${fid}`)).statusCode).toBe(200);

    // China marks received + measurements.
    const rec = await call('cs', 'POST', `/api/china/shipping-requests/${id}/warehouse`, { received: true, actualWeightKg: 8.6, actualDimensionsCm: '40x30x25', warehouseNotes: 'outer box dented' });
    expect(rec.statusCode).toBe(200);
    expect(rec.json().data).toMatchObject({ received: true, actualWeightKg: 8.6, actualDimensionsCm: '40x30x25', warehouseNotes: 'outer box dented' });
    for (const s of PII) expect(JSON.stringify(rec.json())).not.toContain(s);
    expect((await call('cs', 'POST', `/api/china/shipping-requests/${id}/warehouse`, { destCity: 'x' })).statusCode).toBe(400);
    const std = await as(A.token, 'POST', '/api/portal/shipping-requests', { kind: 'FREIGHT_ONLY', goods: 'Lamps', pickupCity: 'Yiwu', destCity: 'Chennai' });
    expect((await call('ia', 'POST', `/api/shipping-requests/${std.json().data.id}/warehouse`, { received: true })).statusCode).toBe(409);

    // Customer sees the receipt; India sees everything.
    const cd = (await as(A.token, 'GET', `/api/portal/shipping-requests/${id}`)).json().data;
    expect(cd.dropShip).toMatchObject({ received: true, actualWeightKg: 8.6 });
    expect(cd.timeline.some((e: any) => /received at our China warehouse/.test(e.text))).toBe(true);
    const ind = (await call('ia', 'GET', `/api/shipping-requests/${id}`)).json().data;
    expect(ind).toMatchObject({ serviceType: 'CHINA_DROP_SHIP', destAddress: '12 Secret Street', actualWeightKg: 8.6 });
    expect(ind.customer.name).toBe('Asha Secretname');
    expect(ind.freightQuotes[0].amount).toBe(65000);
    // India can update warehouse details too.
    expect((await call('is', 'POST', `/api/shipping-requests/${id}/warehouse`, { actualWeightKg: 9 })).json().data.actualWeightKg).toBe(9);
  });
});
