/**
 * Exercises passkey registration and sign-in against a software authenticator
 * (ES256 key + hand-built WebAuthn structures, "none" attestation).
 */
import crypto from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { MemorySheetsDriver } from "@/lib/sheets/memory";
import { setDriver } from "@/lib/sheets";
import { resetSchemaCache, tables } from "@/lib/store/schema";
import { invalidateSheetList } from "@/lib/store/registry";
import {
  listPasskeys,
  mfaOptions,
  passkeyAuthOptions,
  passkeyRegistrationOptions,
  passwordLogin,
  setupOwner,
  verifyPasskeyLogin,
  verifyPasskeyRegistration,
} from "@/lib/services/users";

process.env.APP_SECRET = "test-secret-test-secret-test-secret-1234";

const RP_ID = "kv.example.com";
const ORIGIN = `https://${RP_ID}`;
const ctx = { origin: ORIGIN, rpID: RP_ID, ip: "" };

const b64u = (b: Uint8Array | Buffer) => Buffer.from(b).toString("base64url");
const sha256 = (b: Uint8Array | Buffer | string) => crypto.createHash("sha256").update(b).digest();

class SoftAuthenticator {
  readonly keys = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  readonly credId = crypto.randomBytes(16);
  counter = 0;

  private cosePublicKey(): Uint8Array {
    const jwk = this.keys.publicKey.export({ format: "jwk" }) as { x: string; y: string };
    return isoCBOR.encode(
      new Map<number, number | Uint8Array>([
        [1, 2], // kty: EC2
        [3, -7], // alg: ES256
        [-1, 1], // crv: P-256
        [-2, new Uint8Array(Buffer.from(jwk.x, "base64url"))],
        [-3, new Uint8Array(Buffer.from(jwk.y, "base64url"))],
      ]),
    );
  }

  private authData(attested: boolean): Buffer {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    const flags = 0x01 | 0x04 | (attested ? 0x40 : 0); // UP | UV | AT
    const parts = [sha256(RP_ID), Buffer.from([flags]), counter];
    if (attested) {
      const len = Buffer.alloc(2);
      len.writeUInt16BE(this.credId.length);
      parts.push(Buffer.alloc(16), len, this.credId, Buffer.from(this.cosePublicKey()));
    }
    return Buffer.concat(parts);
  }

  register(challenge: string, origin = ORIGIN) {
    const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge, origin, crossOrigin: false }));
    const attestationObject = isoCBOR.encode(
      new Map<string, unknown>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", new Uint8Array(this.authData(true))],
      ]) as never,
    );
    return {
      id: b64u(this.credId),
      rawId: b64u(this.credId),
      type: "public-key" as const,
      response: {
        clientDataJSON: b64u(clientDataJSON),
        attestationObject: b64u(attestationObject),
        transports: ["internal" as const],
      },
      clientExtensionResults: {},
    };
  }

  authenticate(challenge: string, opts: { counter?: number; origin?: string } = {}) {
    this.counter = opts.counter ?? this.counter + 1;
    const clientDataJSON = Buffer.from(
      JSON.stringify({ type: "webauthn.get", challenge, origin: opts.origin ?? ORIGIN, crossOrigin: false }),
    );
    const authenticatorData = this.authData(false);
    const signature = crypto.sign("sha256", Buffer.concat([authenticatorData, sha256(clientDataJSON)]), this.keys.privateKey);
    return {
      id: b64u(this.credId),
      rawId: b64u(this.credId),
      type: "public-key" as const,
      response: {
        clientDataJSON: b64u(clientDataJSON),
        authenticatorData: b64u(authenticatorData),
        signature: b64u(signature),
      },
      clientExtensionResults: {},
    };
  }
}

beforeEach(() => {
  setDriver(new MemorySheetsDriver());
  resetSchemaCache();
  invalidateSheetList();
});

describe("passkeys", () => {
  it("registers a passkey, requires it at login, and verifies assertions", async () => {
    const user = await setupOwner({ username: "admin", password: "correct horse battery" });
    const auth = new SoftAuthenticator();

    const regOptions = await passkeyRegistrationOptions(user, RP_ID);
    expect(regOptions.rp.id).toBe(RP_ID);
    const pk = await verifyPasskeyRegistration(user, auth.register(regOptions.challenge), regOptions.challenge, "Laptop", ctx);
    expect(pk.credential_id).toBe(b64u(auth.credId));
    expect((await listPasskeys(user.id)).map((p) => p.name)).toEqual(["Laptop"]);

    // Password alone is no longer enough.
    expect((await passwordLogin("admin", "correct horse battery", "")).status).toBe("mfa");
    expect(await mfaOptions(user.id)).toMatchObject({ passkeys: true, totp: false });

    const authOptions = await passkeyAuthOptions(user.id, RP_ID);
    expect(authOptions.allowCredentials?.[0].id).toBe(b64u(auth.credId));
    const loggedIn = await verifyPasskeyLogin(user.id, auth.authenticate(authOptions.challenge) as never, authOptions.challenge, ctx);
    expect(loggedIn.id).toBe(user.id);
    const t = await tables();
    expect((await t.passkeys.all({ fresh: true }))[0].counter).toBe(1);
  });

  it("rejects wrong challenges, wrong origins and cloned authenticators", async () => {
    const user = await setupOwner({ username: "admin", password: "correct horse battery" });
    const auth = new SoftAuthenticator();
    const reg = await passkeyRegistrationOptions(user, RP_ID);
    await expect(
      verifyPasskeyRegistration(user, auth.register(reg.challenge, "https://evil.example"), reg.challenge, "x", ctx),
    ).rejects.toMatchObject({ code: "bad_request" });
    await verifyPasskeyRegistration(user, auth.register(reg.challenge), reg.challenge, "x", ctx);

    const opts = await passkeyAuthOptions(user.id, RP_ID);
    await expect(
      verifyPasskeyLogin(user.id, auth.authenticate("not-the-challenge") as never, opts.challenge, ctx),
    ).rejects.toMatchObject({ code: "unauthorized" });
    await expect(
      verifyPasskeyLogin(user.id, auth.authenticate(opts.challenge, { origin: "https://evil.example" }) as never, opts.challenge, ctx),
    ).rejects.toMatchObject({ code: "unauthorized" });

    await verifyPasskeyLogin(user.id, auth.authenticate(opts.challenge, { counter: 10 }) as never, opts.challenge, ctx);
    // A signature counter that goes backwards indicates a cloned authenticator.
    await expect(
      verifyPasskeyLogin(user.id, auth.authenticate(opts.challenge, { counter: 5 }) as never, opts.challenge, ctx),
    ).rejects.toMatchObject({ code: "unauthorized" });
  });
});
