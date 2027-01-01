-- Only the first-party publisher used by staff moderation and the seed importer
-- can add or revise a listing. Old Squad clients cannot publish via a stale session.
CREATE TRIGGER IF NOT EXISTS marketplace_staff_create
BEFORE INSERT ON listings
WHEN NEW.creator_kind <> 'autohand' OR NEW.publisher_id <> 'autohand-squad-team'
  OR NOT EXISTS (SELECT 1 FROM publishers WHERE id=NEW.publisher_id AND kind='autohand'
    AND issuer='https://autohand.ai' AND subject='autohand-squad-team')
BEGIN
  SELECT RAISE(ABORT,'marketplace_staff_required');
END;
CREATE TRIGGER IF NOT EXISTS marketplace_staff_update
BEFORE UPDATE OF publisher_id,creator_kind,version,content_hash,status ON listings
WHEN NEW.status='published' AND (OLD.publisher_id <> 'autohand-squad-team'
  OR NEW.publisher_id <> 'autohand-squad-team' OR NEW.creator_kind <> 'autohand')
BEGIN
  SELECT RAISE(ABORT,'marketplace_staff_required');
END;
CREATE TRIGGER IF NOT EXISTS marketplace_staff_version
BEFORE INSERT ON listing_versions
WHEN NOT EXISTS (SELECT 1 FROM listings WHERE id=NEW.listing_id
  AND publisher_id='autohand-squad-team' AND creator_kind='autohand')
BEGIN
  SELECT RAISE(ABORT,'marketplace_staff_required');
END;
