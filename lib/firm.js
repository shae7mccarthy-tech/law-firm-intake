// The firm's own data the agent works against. In a real deployment this comes from
// the firm's case management system (e.g. Clio) or a Google Sheet, not a file.
// Everything here is fictional.

export const FIRM = {
  name: process.env.FIRM_NAME || "Harbour & Co Solicitors",

  // Who gets alerted for each department, and who handles escalations.
  departments: {
    conveyancing:       { head: "Rhian Price",   email: "rhian.price@harbour.example" },
    family:             { head: "Owen Davies",   email: "owen.davies@harbour.example" },
    wills_probate:      { head: "Catrin Lewis",  email: "catrin.lewis@harbour.example" },
    employment:         { head: "Tom Hughes",    email: "tom.hughes@harbour.example" },
    personal_injury:    { head: "Sian Morgan",   email: "sian.morgan@harbour.example" },
    dispute_resolution: { head: "Gareth Evans",  email: "gareth.evans@harbour.example" },
  },
  supervisor: { name: "Helen Rees (Practice Manager)", email: "helen.rees@harbour.example" },

  // Existing clients and the other side on live matters. Used for the conflict check.
  // A new enquirer whose opponent is on this list is a possible conflict.
  conflictRecords: [
    { name: "Westbay Supplies Ltd", relationship: "existing client", matter: "Debt recovery (dispute resolution)" },
    { name: "Porthcawl Marine Services", relationship: "existing client", matter: "Commercial lease" },
    { name: "Daniel Whitfield", kind: "person", relationship: "other side on a live matter", matter: "Family: financial remedy" },
    { name: "Coastline Lettings", relationship: "existing client", matter: "Landlord possession claims" },
    { name: "Bevan Construction Ltd", relationship: "other side on a live matter", matter: "Personal injury claim" },
  ],
};
