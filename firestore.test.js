const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const OWNER_UID = "owner_shivam_1";
const STAFF_UID = "staff_ramesh_2";
const OUTSIDER_UID = "outsider_mallory_9";
const WORKSPACE_ID = "ws_shivam_001";
const JOIN_CODE = "SHV482";

const [emulatorHost, emulatorPortStr] = (
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085"
).split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

function pastDate(msAgo = 2000) {
  return new Date(Date.now() - msAgo);
}

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

async function seedWorkspaceWithTwoMembers() {
  const ts = pastDate(10000);
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await db.collection("workspaces").doc(WORKSPACE_ID).set({
      name: "Shivam Wholesale",
      joinCode: JOIN_CODE,
      ownerId: OWNER_UID,
      ownerName: "Owner",
      memberUids: [OWNER_UID, STAFF_UID],
      createdAt: ts,
      updatedAt: ts,
    });
    await db.collection("join_codes").doc(JOIN_CODE).set({
      workspaceId: WORKSPACE_ID,
      workspaceName: "Shivam Wholesale",
      ownerId: OWNER_UID,
      createdAt: ts,
    });
  });
}

test("Unauthenticated users cannot read or write any collection", async () => {
  await seedWorkspaceWithTwoMembers();
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  const ts = pastDate();

  await assertFails(unauthDb.collection("users").doc(OWNER_UID).get());
  await assertFails(unauthDb.collection("join_codes").doc(JOIN_CODE).get());
  await assertFails(unauthDb.collection("workspaces").doc(WORKSPACE_ID).get());
  await assertFails(
    unauthDb
      .collection("workspaces")
      .doc(WORKSPACE_ID)
      .collection("order_items")
      .doc("item_1")
      .set({
        workspaceId: WORKSPACE_ID,
        vendorName: "ABC Party",
        vendorKey: "abc_party",
        companyName: "Crazy Cat",
        companyKey: "crazy_cat",
        productName: "PIN No. 1",
        productKey: "pin_no_1",
        quantity: 20,
        unit: "Box",
        lastSubmissionId: "sub_1",
        memberUids: [OWNER_UID],
        createdByUid: OWNER_UID,
        createdByName: "Owner",
        lastUpdatedByUid: OWNER_UID,
        lastUpdatedByName: "Owner",
        createdAt: ts,
        updatedAt: ts,
      })
  );
});

test("User profile: owner CRUD succeeds, cross-user access and list queries fail", async () => {
  const ownerDb = testEnv.authenticatedContext(OWNER_UID).firestore();
  const outsiderDb = testEnv.authenticatedContext(OUTSIDER_UID).firestore();
  const ts = pastDate(5000);

  await assertSucceeds(
    ownerDb.collection("users").doc(OWNER_UID).set({
      userId: OWNER_UID,
      displayName: "Ahemad",
      preferredLocale: "hi-IN",
      createdAt: ts,
      updatedAt: ts,
    })
  );

  await assertSucceeds(
    ownerDb.collection("users").doc(OWNER_UID).update({
      activeWorkspaceId: WORKSPACE_ID,
      preferredLocale: "gu-IN",
      updatedAt: pastDate(1000),
    })
  );

  // Cross-user read & listing users must fail
  await assertFails(outsiderDb.collection("users").doc(OWNER_UID).get());
  await assertFails(ownerDb.collection("users").get());
  // Ghost field rejected
  await assertFails(
    ownerDb.collection("users").doc(OWNER_UID).update({
      isAdmin: true,
      updatedAt: pastDate(500),
    })
  );
});

test("Workspace creation batch with join_code and staff join via join_code succeed", async () => {
  const ownerDb = testEnv.authenticatedContext(OWNER_UID).firestore();
  const staffDb = testEnv.authenticatedContext(STAFF_UID).firestore();
  const ts = pastDate(5000);

  const batch = ownerDb.batch();
  batch.set(ownerDb.collection("workspaces").doc(WORKSPACE_ID), {
    name: "Shivam Wholesale",
    joinCode: JOIN_CODE,
    ownerId: OWNER_UID,
    ownerName: "Owner",
    memberUids: [OWNER_UID],
    createdAt: ts,
    updatedAt: ts,
  });
  batch.set(ownerDb.collection("join_codes").doc(JOIN_CODE), {
    workspaceId: WORKSPACE_ID,
    workspaceName: "Shivam Wholesale",
    ownerId: OWNER_UID,
    createdAt: ts,
  });
  await assertSucceeds(batch.commit());

  // Listing join_codes is forbidden
  await assertFails(staffDb.collection("join_codes").get());
  // Exact code lookup succeeds
  await assertSucceeds(staffDb.collection("join_codes").doc(JOIN_CODE).get());

  // Staff joins workspace by adding only their own UID
  await assertSucceeds(
    staffDb.collection("workspaces").doc(WORKSPACE_ID).update({
      memberUids: [OWNER_UID, STAFF_UID],
      updatedAt: pastDate(1000),
    })
  );

  // Filtered workspace list query succeeds; unfiltered fails
  await assertSucceeds(
    staffDb.collection("workspaces").where("memberUids", "array-contains", STAFF_UID).get()
  );
  await assertFails(staffDb.collection("workspaces").get());
});

test("Company-Vendor mappings: member create, update, filtered list succeed; outsider & ghost keys fail", async () => {
  await seedWorkspaceWithTwoMembers();
  const ownerDb = testEnv.authenticatedContext(OWNER_UID).firestore();
  const staffDb = testEnv.authenticatedContext(STAFF_UID).firestore();
  const outsiderDb = testEnv.authenticatedContext(OUTSIDER_UID).firestore();
  const ts = pastDate(5000);

  const mappingRef = ownerDb
    .collection("workspaces")
    .doc(WORKSPACE_ID)
    .collection("company_mappings")
    .doc("crazy_cat");

  await assertSucceeds(
    mappingRef.set({
      workspaceId: WORKSPACE_ID,
      companyName: "Crazy Cat",
      companyKey: "crazy_cat",
      vendorName: "ABC Party",
      vendorKey: "abc_party",
      memberUids: [OWNER_UID, STAFF_UID],
      createdByUid: OWNER_UID,
      createdByName: "Owner",
      updatedByUid: OWNER_UID,
      updatedByName: "Owner",
      createdAt: ts,
      updatedAt: ts,
    })
  );

  // Staff can update vendor mapping
  await assertSucceeds(
    staffDb
      .collection("workspaces")
      .doc(WORKSPACE_ID)
      .collection("company_mappings")
      .doc("crazy_cat")
      .update({
        vendorName: "XYZ Traders",
        vendorKey: "xyz_traders",
        updatedByUid: STAFF_UID,
        updatedByName: "Ramesh",
        updatedAt: pastDate(1000),
      })
  );

  // Filtered list query succeeds; unfiltered fails
  await assertSucceeds(
    staffDb
      .collection("workspaces")
      .doc(WORKSPACE_ID)
      .collection("company_mappings")
      .where("memberUids", "array-contains", STAFF_UID)
      .get()
  );
  await assertFails(
    staffDb
      .collection("workspaces")
      .doc(WORKSPACE_ID)
      .collection("company_mappings")
      .get()
  );

  // Outsider read, forged filter query, and write rejected; own filter returns 0 docs
  await assertFails(
    outsiderDb
      .collection("workspaces")
      .doc(WORKSPACE_ID)
      .collection("company_mappings")
      .doc("crazy_cat")
      .get()
  );
  await assertFails(
    outsiderDb
      .collection("workspaces")
      .doc(WORKSPACE_ID)
      .collection("company_mappings")
      .where("memberUids", "array-contains", OWNER_UID)
      .get()
  );
  await assertFails(
    outsiderDb
      .collection("workspaces")
      .doc(WORKSPACE_ID)
      .collection("company_mappings")
      .doc("hack_brand")
      .set({
        workspaceId: WORKSPACE_ID,
        companyName: "Hack",
        companyKey: "hack",
        vendorName: "Evil",
        vendorKey: "evil",
        memberUids: [OUTSIDER_UID],
        createdByUid: OUTSIDER_UID,
        createdByName: "Mallory",
        updatedByUid: OUTSIDER_UID,
        updatedByName: "Mallory",
        createdAt: ts,
        updatedAt: ts,
      })
  );
  // Shadow update with ghost field rejected
  await assertFails(
    staffDb
      .collection("workspaces")
      .doc(WORKSPACE_ID)
      .collection("company_mappings")
      .doc("crazy_cat")
      .update({
        vendorName: "XYZ Traders",
        isVerified: true,
        updatedByUid: STAFF_UID,
        updatedByName: "Ramesh",
        updatedAt: pastDate(500),
      })
  );
});

test("Pending order items: multi-user add, quantity aggregation, clear vendor, and negative bounds", async () => {
  await seedWorkspaceWithTwoMembers();
  const ownerDb = testEnv.authenticatedContext(OWNER_UID).firestore();
  const staffDb = testEnv.authenticatedContext(STAFF_UID).firestore();
  const outsiderDb = testEnv.authenticatedContext(OUTSIDER_UID).firestore();
  const ts = pastDate(5000);

  const itemId = "abc_party__crazy_cat__pin_no_1__box";
  const ownerItemRef = ownerDb
    .collection("workspaces")
    .doc(WORKSPACE_ID)
    .collection("order_items")
    .doc(itemId);

  // Owner adds 20 Box
  await assertSucceeds(
    ownerItemRef.set({
      workspaceId: WORKSPACE_ID,
      vendorName: "ABC Party",
      vendorKey: "abc_party",
      companyName: "Crazy Cat",
      companyKey: "crazy_cat",
      productName: "PIN No. 1",
      productKey: "pin_no_1",
      quantity: 20,
      unit: "Box",
      lastSubmissionId: "sub_owner_1",
      memberUids: [OWNER_UID, STAFF_UID],
      createdByUid: OWNER_UID,
      createdByName: "Owner",
      lastUpdatedByUid: OWNER_UID,
      lastUpdatedByName: "Owner",
      createdAt: ts,
      updatedAt: ts,
    })
  );

  // Staff adds 15 more Box -> aggregated quantity 35
  await assertSucceeds(
    staffDb
      .collection("workspaces")
      .doc(WORKSPACE_ID)
      .collection("order_items")
      .doc(itemId)
      .update({
        quantity: 35,
        lastSubmissionId: "sub_staff_2",
        lastUpdatedByUid: STAFF_UID,
        lastUpdatedByName: "Ramesh",
        updatedAt: pastDate(1000),
      })
  );

  // Filtered list query succeeds; unfiltered fails
  await assertSucceeds(
    staffDb
      .collection("workspaces")
      .doc(WORKSPACE_ID)
      .collection("order_items")
      .where("memberUids", "array-contains", STAFF_UID)
      .get()
  );
  await assertFails(
    staffDb
      .collection("workspaces")
      .doc(WORKSPACE_ID)
      .collection("order_items")
      .get()
  );

  // Reject invalid quantity (0), future timestamp, immutable createdAt edit, @DocumentId 'id' field, and outsider delete
  await assertFails(
    staffDb
      .collection("workspaces")
      .doc(WORKSPACE_ID)
      .collection("order_items")
      .doc(itemId)
      .update({
        quantity: 0,
        lastUpdatedByUid: STAFF_UID,
        lastUpdatedByName: "Ramesh",
        updatedAt: pastDate(500),
      })
  );
  await assertFails(
    staffDb
      .collection("workspaces")
      .doc(WORKSPACE_ID)
      .collection("order_items")
      .doc(itemId)
      .update({
        quantity: 40,
        lastUpdatedByUid: STAFF_UID,
        lastUpdatedByName: "Ramesh",
        updatedAt: new Date(Date.now() + 60000),
      })
  );
  await assertFails(
    staffDb
      .collection("workspaces")
      .doc(WORKSPACE_ID)
      .collection("order_items")
      .doc(itemId)
      .update({
        createdAt: pastDate(100),
        lastUpdatedByUid: STAFF_UID,
        lastUpdatedByName: "Ramesh",
        updatedAt: pastDate(100),
      })
  );
  await assertFails(
    ownerDb
      .collection("workspaces")
      .doc(WORKSPACE_ID)
      .collection("order_items")
      .doc("fresh_bad_id_field")
      .set({
        id: "fresh_bad_id_field",
        workspaceId: WORKSPACE_ID,
        vendorName: "ABC Party",
        vendorKey: "abc_party",
        companyName: "Crazy Cat",
        companyKey: "crazy_cat",
        productName: "PIN No. 2",
        productKey: "pin_no_2",
        quantity: 40,
        unit: "Box",
        lastSubmissionId: "sub_bad",
        memberUids: [OWNER_UID, STAFF_UID],
        createdByUid: OWNER_UID,
        createdByName: "Owner",
        lastUpdatedByUid: OWNER_UID,
        lastUpdatedByName: "Owner",
        createdAt: ts,
        updatedAt: ts,
      })
  );
  await assertFails(
    outsiderDb
      .collection("workspaces")
      .doc(WORKSPACE_ID)
      .collection("order_items")
      .doc(itemId)
      .delete()
  );

  // Member clearing vendor's order succeeds
  await assertSucceeds(ownerItemRef.delete());
});

test("Activity logs: member create & filtered list succeed; spoofing actorUid fails", async () => {
  await seedWorkspaceWithTwoMembers();
  const staffDb = testEnv.authenticatedContext(STAFF_UID).firestore();
  const ts = pastDate(2000);

  await assertSucceeds(
    staffDb
      .collection("workspaces")
      .doc(WORKSPACE_ID)
      .collection("activity_logs")
      .doc("log_1")
      .set({
        workspaceId: WORKSPACE_ID,
        actionType: "ADD",
        vendorName: "ABC Party",
        companyName: "Crazy Cat",
        summary: "PIN No. 1 +20 Box",
        actorUid: STAFF_UID,
        actorName: "Ramesh",
        memberUids: [OWNER_UID, STAFF_UID],
        createdAt: ts,
      })
  );

  // Actor spoofing fails
  await assertFails(
    staffDb
      .collection("workspaces")
      .doc(WORKSPACE_ID)
      .collection("activity_logs")
      .doc("log_spoof")
      .set({
        workspaceId: WORKSPACE_ID,
        actionType: "ADD",
        vendorName: "ABC Party",
        companyName: "Crazy Cat",
        summary: "Spoofed entry",
        actorUid: OWNER_UID,
        actorName: "Owner",
        memberUids: [OWNER_UID, STAFF_UID],
        createdAt: ts,
      })
  );

  await assertSucceeds(
    staffDb
      .collection("workspaces")
      .doc(WORKSPACE_ID)
      .collection("activity_logs")
      .where("memberUids", "array-contains", STAFF_UID)
      .get()
  );
  await assertFails(
    staffDb
      .collection("workspaces")
      .doc(WORKSPACE_ID)
      .collection("activity_logs")
      .get()
  );
});
