/**
 * Columns that hold personal or staff data in the HARSAC source layers (hospital owners and
 * contact numbers, jail officers, school/ITI contacts, the usernames of GIS editors, ...).
 * They are never sent to the browser: every query that serialises a whole row goes through
 * publicPropsSql(), which drops them in SQL, so map tiles, identify, query and export all agree.
 *
 * Add a column here (lowercase) when a new layer brings one; it is removed from every table.
 */
const PRIVATE_COLUMNS = [
  // people and their contact details
  'owner_name',
  'designation',
  'contact_no',
  'contact_number',
  'contact_emergency',
  'contact_landline',
  'contact_mobile',
  'mobile',
  'mobile_no',
  'phone',
  'phone_no',
  'email',
  'e_mail',
  'email_id',
  'fax_no',
  'jail_superintendent_name',
  'jail_officer_category',
  'jail_officer_rank',
  // staff accounts and machines that edited the source GIS
  'user_name',
  'local_ip_address',
  'creationuser',
  'lastuser',
  'last_updated_by',
  'created_us',
  'last_edite',
  'last_edi_1',
];

/** `(to_jsonb(alias) - 'geom' - '{...}'::text[])`: a row's attributes without geometry or private columns. */
function publicPropsSql(alias = 't') {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('bad alias');
  return `(to_jsonb(${alias}) - 'geom' - '{${PRIVATE_COLUMNS.join(',')}}'::text[])`;
}

/** Same rule for an object already in JS (e.g. a cached ArcGIS feature). */
function stripPrivate(props) {
  if (!props || typeof props !== 'object') return props;
  const out = {};
  for (const [k, v] of Object.entries(props)) {
    if (!PRIVATE_COLUMNS.includes(String(k).toLowerCase())) out[k] = v;
  }
  return out;
}

module.exports = { PRIVATE_COLUMNS, publicPropsSql, stripPrivate };
