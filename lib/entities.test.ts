import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeEntities } from "./entities.ts";

test("a headline reads as its writer typed it", () => {
  // the News front's lead, 19 Nov 2026: hex entities that had passed through one decoding of &amp;
  assert.equal(decodeEntities("&#x2018;Nvidia&#x2019;s turmoil has me spooked&#x2019;: Should I sell &#x2014; or ride out the storm?"), "‘Nvidia’s turmoil has me spooked’: Should I sell — or ride out the storm?");
  // encoded twice by the feed
  assert.equal(decodeEntities("&amp;#x2018;Nvidia&amp;#x2019;s"), "‘Nvidia’s");
  assert.equal(decodeEntities("AT&amp;amp;T"), "AT&T");
  // decimal, named, and the five the old code knew
  assert.equal(decodeEntities("Fed&#8217;s move &ndash; rates &lt; 4% &amp; falling &quot;soon&quot;"), "Fed’s move – rates < 4% & falling \"soon\"");
  assert.equal(decodeEntities("It&#39;s &apos;fine&apos;&nbsp;now"), "It's 'fine' now");
  // what is not an entity is left as typed; a code that is no character is dropped
  assert.equal(decodeEntities("R&D spend; a & b; &notathing;"), "R&D spend; a & b; &notathing;");
  assert.equal(decodeEntities("a&#0;b&#xD800;c"), "abc");
  assert.equal(decodeEntities("plain"), "plain");
});
