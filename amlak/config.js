// Connection to the backend that stores the data (the stack in server/).
// Both values are safe to publish: the publishable key only lets a signed-in
// user reach rows of their own org (row level security does the enforcing).
window.AMLAK_CONFIG = {
  supabaseUrl: '',
  supabaseKey: '',
  // true when the backend cannot send email (no password-reset links).
  noEmail: true,
};
