/* global assert, setup, suite, test, teardown, sinon, THREE */
var sinonTest = require("sinon-test");
sinon.test = sinonTest(sinon);
require('aframe');
var helpers = require('./helpers');
var naf = require('../../src/NafIndex');

require('../../src/components/networked');

suite('networked', function() {
  var scene;
  var entity;
  var networked;
  var networkedSystem;

  function initScene(done) {
    var opts = {
      assets: [
        "<template id='t1'><a-entity><a-entity class='template-child'></a-entity></a-entity></template>"
      ],
      entity: '<a-entity networked="template:#t1" position="1 2 3" rotation="4 3.5 2"><a-box></a-box></a-entity>'
    };
    scene = helpers.sceneFactory(opts);
    naf.utils.whenEntityLoaded(scene, done);
  }

  setup(function(done) {
    naf.clientId = 'owner1';
    naf.connection.setNetworkAdapter(new helpers.MockNetworkAdapter());
    initScene(function() {
      entity = document.querySelector('a-entity');
      networked = entity.components['networked'];
      networkedSystem = scene.systems['networked'];
      networked.data.networkId = '';
      done();
    });
  });

  teardown(function() {
    scene.parentElement.removeChild(scene);
  });

  suite('Setup', function() {

    test('creates entity', function() {
      assert.isOk(entity);
    });

    test('creates component', function() {
      assert.isOk(networked);
    });
  });

  suite('init', function() {

    test('sets networkId and element id', sinon.test(function() {
      this.stub(naf.utils, 'createNetworkId').returns('nid1');

      networked.el.id = ''
      networked.init();

      var result = networked.data.networkId;
      assert.equal(result, 'nid1');
      assert.equal(entity.id, 'naf-nid1');
    }));

    test('retains networkId after component update', sinon.test(function() {
      this.stub(naf.utils, 'createNetworkId').returns('nid-after-load');

      networked.init();

      // A-Frame can call updateComponents for mulitple reasons. This can result in component data being rebuilt.
      entity.updateComponents();
      assert.equal(networked.data.networkId, 'nid-after-load');
    }));

    test('sets owner', sinon.test(function() {
      networked.init();
      document.body.dispatchEvent(new Event('loggedIn'));

      var result = networked.data.owner;
      assert.equal(result, 'owner1');
    }));

    test('sets null parent when has no parent', function() {
      naf.clientId = 'owner1';

      networked.init();
      document.body.dispatchEvent(new Event('loggedIn'));

      var result = networked.parent;
      assert.isNull(result);
    });

    test('registers entity', sinon.test(function() {
      var networkId = 'nid2';
      this.stub(naf.utils, 'createNetworkId').returns(networkId);
      var stub = this.stub(naf.entities, 'registerEntity');

      networked.init();

      assert.isTrue(stub.calledWith('nid2', entity));
    }));

    test('attaches local template', function() {
      var templateChild = entity.querySelector('.template-child');
      assert.isOk(templateChild);
    });
  });

  suite('tick', function() {

    test('syncs if need to', sinon.test(function() {
      this.stub(networked, 'syncDirty');
      networkedSystem.nextSyncTime = 4000;

      networkedSystem.tick(4000);

      assert.isTrue(networked.syncDirty.calledOnce);
    }));

    test('does not sync if does not need to', sinon.test(function() {
      this.stub(networked, 'syncDirty');
      networkedSystem.nextSyncTime = 4000;

      networkedSystem.tick(3900);

      assert.isFalse(networked.syncDirty.calledOnce);
    }));
  });

  suite('syncAll', function() {

    test('broadcasts uncompressed data', sinon.test(function() {
      this.stub(naf.utils, 'createNetworkId').returns('network1');
      this.stub(naf.connection, 'broadcastDataGuaranteed');

      var expected = {
        networkId: 'network1',
        owner: 'owner1',
        creator: 'owner1',
        lastOwnerTime: -1,
        template: '#t1',
        persistent: false,
        parent: null,
        components: {
          0: new THREE.Vector3(1, 2, 3),
          1: { x: 4, y: 3.5, z: 2 }
        },
        isFirstSync: false
      };

      networked.init();
      document.body.dispatchEvent(new Event('loggedIn'));
      networked.syncAll();

      var called = naf.connection.broadcastDataGuaranteed.calledWithExactly('u', expected);
      assert.isTrue(called);
    }));
  });

  suite('takeOwnership', function() {

    function ownedByOther(lastOwnerTime) {
      networked.init();
      networked.data.owner = 'owner2';
      networked.lastOwnerTime = lastOwnerTime;
    }

    test('takes ownership at the current server time', sinon.test(function() {
      this.stub(naf.connection, 'getServerTime').returns(2000);
      this.stub(naf.connection, 'broadcastDataGuaranteed');
      ownedByOther(1000);

      assert.isTrue(networked.takeOwnership());
      assert.isTrue(networked.isMine());
      assert.equal(networked.lastOwnerTime, 2000);
    }));

    test('takes ownership when the clock of the last owner is ahead of ours', sinon.test(function() {
      this.stub(naf.connection, 'getServerTime').returns(1000);
      this.stub(naf.connection, 'broadcastDataGuaranteed');
      ownedByOther(1500);

      assert.isTrue(networked.takeOwnership());
      assert.isTrue(networked.isMine());
      // The other clients ignore an update whose lastOwnerTime is older than the one they have
      assert.isAbove(networked.lastOwnerTime, 1500);
    }));

    test('announces the owner at the next tick, in one reliable message carrying the change', sinon.test(function() {
      this.stub(naf.connection, 'getServerTime').returns(2000);
      this.stub(naf.connection, 'broadcastData');
      this.stub(naf.connection, 'broadcastDataGuaranteed');
      networkedSystem.init();
      ownedByOther(1000);
      networked.data.networkId = 'network1';

      // Taken to change something, the change made right after
      networked.takeOwnership();
      networked.el.setAttribute('rotation', { x: 9, y: 8, z: 7 });
      // Nothing sent yet: an announcement sent now would carry the rotation before the change
      assert.isFalse(naf.connection.broadcastDataGuaranteed.called);

      networkedSystem.tick(4000);

      // One message, over the reliable channel the announcement always used
      assert.isFalse(naf.connection.broadcastData.called);
      assert.isTrue(naf.connection.broadcastDataGuaranteed.calledOnce);
      var call = naf.connection.broadcastDataGuaranteed.getCall(0);
      assert.equal(call.args[0], 'um');
      assert.equal(call.args[1].d.length, 1);
      var update = call.args[1].d[0];
      assert.equal(update.owner, 'owner1');
      assert.equal(update.lastOwnerTime, 2000);
      // The whole state, the change included
      assert.deepEqual(update.components[0], new THREE.Vector3(1, 2, 3));
      assert.deepEqual(update.components[1], { x: 9, y: 8, z: 7 });

      // Announced once: the next tick sends only what changes
      networked.el.setAttribute('rotation', { x: 1, y: 1, z: 1 });
      networkedSystem.tick(8000);
      assert.isTrue(naf.connection.broadcastData.calledOnce);
      assert.deepEqual(naf.connection.broadcastData.getCall(0).args[1].d[0].components, { 1: { x: 1, y: 1, z: 1 } });
    }));

    test('announces at the next tick even between two syncs, without moving the next sync', sinon.test(function() {
      this.stub(naf.connection, 'getServerTime').returns(2000);
      this.stub(naf.connection, 'broadcastData');
      this.stub(naf.connection, 'broadcastDataGuaranteed');
      networkedSystem.init();
      networkedSystem.nextSyncTime = 4000;
      ownedByOther(1000);
      networked.data.networkId = 'network1';

      networked.takeOwnership();
      networked.el.setAttribute('rotation', { x: 9, y: 8, z: 7 });
      networkedSystem.tick(3900);

      assert.isTrue(naf.connection.broadcastDataGuaranteed.calledOnce);
      var update = naf.connection.broadcastDataGuaranteed.getCall(0).args[1].d[0];
      assert.equal(update.owner, 'owner1');
      assert.deepEqual(update.components[1], { x: 9, y: 8, z: 7 });
      assert.isFalse(networked.ownershipToAnnounce);
      assert.isFalse(networkedSystem.ownershipToAnnounce);
      assert.equal(networkedSystem.nextSyncTime, 4000);

      // Nothing more until the next sync
      networked.el.setAttribute('rotation', { x: 1, y: 1, z: 1 });
      networkedSystem.tick(3950);
      assert.isFalse(naf.connection.broadcastData.called);
      networkedSystem.tick(4000);
      assert.isTrue(naf.connection.broadcastData.calledOnce);
    }));

    test('announces nothing when somebody else took it before the next tick', sinon.test(function() {
      this.stub(naf.connection, 'getServerTime').returns(2000);
      this.stub(naf.connection, 'broadcastData');
      this.stub(naf.connection, 'broadcastDataGuaranteed');
      networkedSystem.init();
      ownedByOther(1000);

      networked.takeOwnership();
      networked.networkUpdate({ owner: 'owner3', lastOwnerTime: 3000, persistent: false, components: {} });
      networkedSystem.tick(4000);

      assert.isFalse(naf.connection.broadcastData.called);
      assert.isFalse(naf.connection.broadcastDataGuaranteed.called);
      assert.isFalse(networked.ownershipToAnnounce);
    }));

    test('does nothing when the entity is already ours', sinon.test(function() {
      this.stub(naf.connection, 'getServerTime').returns(2000);
      networked.init();
      networked.lastOwnerTime = 1000;

      assert.isFalse(networked.takeOwnership());
      assert.equal(networked.lastOwnerTime, 1000);
    }));
  });

  suite('syncDirty', function() {

    test('syncs data that has changed', sinon.test(function() {
      this.stub(naf.utils, 'createNetworkId').returns('network1');
      this.stub(naf.connection, 'broadcastData');

      var expected = { d: [{
        networkId: 'network1',
        creator: 'owner1',
        owner: 'owner1',
        lastOwnerTime: -1,
        persistent: false,
        parent: null,
        template: '#t1',
        components: {
          1: { x: 9, y: 8, z: 7 }
        },
        isFirstSync: false
      }] };

      networkedSystem.init();
      networked.init();

      // Force initial sync instead of waiting on onConnected
      networked.syncAll();

      networked.el.setAttribute("rotation", { x: 9, y: 8, z: 7 });

      networkedSystem.tick(4000);

      var called = naf.connection.broadcastData.calledWithExactly('um', expected);
      assert.isTrue(called, `called with ${JSON.stringify(naf.connection.broadcastData.getCall(0).args[1])}, expected ${JSON.stringify(expected)}`);
    }));

    test('sets next sync time', sinon.test(function() {
      this.stub(naf.connection, 'broadcastData');
      this.spy(networkedSystem, 'updateNextSyncTime');

      networkedSystem.init();
      networkedSystem.tick(1000);

      assert.isTrue(networkedSystem.updateNextSyncTime.calledOnce);
    }));
  });

  suite('gatherComponentsData', function() {
    test('get position and rotation on full sync of root', function () {
      var result = networked.gatherComponentsData(true);

      var expected = {
        0: new THREE.Vector3(1,2,3),
        1: { x: 4, y: 3.5, z: 2 }
      };

      assert.deepEqual(result, expected);
    });

    test('get position and rotation on dirty sync of root', function () {

      networked.cachedData = [
        { x: 1, y: 2, z: 3 },
        { x: 4, y: 3.5, z: 2 }
      ];

      networked.el.setAttribute("rotation", { x: 9, y: 8, z: 7 });

      var result = networked.gatherComponentsData(false);

      var expected = {
        1: { x: 9, y: 8, z: 7 }
      };

      assert.deepEqual(result, expected);
    });
  });
});
