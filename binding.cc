#include <assert.h>
#include <bare.h>
#include <dns_sd.h>
#include <js.h>
#include <jstl.h>
#include <jstl/std.h>
#include <poll.h>
#include <set>
#include <stdio.h>
#include <string.h>
#include <string>
#include <tuple>
#include <uv.h>
#include <vector>

using bare_bonjour_apple_txt_t = std::vector<std::tuple<std::string, std::string>>;

struct bare_bonjour_apple_op_t;

// A request with a socket of its own, polled on the loop: a registration, or
// a connection that operations share.
struct bare_bonjour_apple_t {
  uv_poll_t poll;

  DNSServiceRef ref;

  js_env_t *env;
  js_ref_t *ctx;
  js_ref_t *on_result;
  js_ref_t *on_error;

  const char *syscall;
  const char *failure;

  bool closing;

  // A connection calls on_result after every batch of results, and ends the
  // operations that share it when it closes.
  bool shared;
  std::set<bare_bonjour_apple_op_t *> ops;

  js_deferred_teardown_t *teardown;
};

// An operation on a shared connection, so it costs no socket of its own.
struct bare_bonjour_apple_op_t {
  DNSServiceRef ref;

  bare_bonjour_apple_t *connection;

  js_ref_t *ctx;
  js_ref_t *on_result;
  js_ref_t *on_error;

  const char *syscall;
};

using bare_bonjour_apple__on_register_fn = js_function_t<void, js_receiver_t, std::string>;
using bare_bonjour_apple__on_flush_fn = js_function_t<void, js_receiver_t>;
using bare_bonjour_apple__on_browse_fn = js_function_t<void, js_receiver_t, bool, uint32_t, std::string, std::string, std::string>;
using bare_bonjour_apple__on_address_fn = js_function_t<void, js_receiver_t, bool, std::string>;
using bare_bonjour_apple__on_error_fn = js_function_t<void, js_receiver_t, std::string, std::string>;

// Maps an error onto the codes shared by every bare-bonjour package, and
// writes its message.
static const char *
bare_bonjour_apple__error(const char *syscall, const char *failure, DNSServiceErrorType error, char *message, size_t len) {
  const char *code = failure;
  const char *hint = "";

  switch (error) {
  case kDNSServiceErr_NoAuth:
  case kDNSServiceErr_PolicyDenied:
    code = "LOCAL_NETWORK_DENIED";
    hint = ": local network access denied, list the service type in NSBonjourServices and set NSLocalNetworkUsageDescription";
    break;
  case kDNSServiceErr_ServiceNotRunning:
  case kDNSServiceErr_DefunctConnection:
    code = "SERVICE_UNAVAILABLE";
    break;
  }

  snprintf(message, len, "%s failed (%d)%s", syscall, error, hint);

  return code;
}

// The request failed to start, so it throws instead.
static void
bare_bonjour_apple__throw(js_env_t *env, const char *syscall, const char *failure, DNSServiceErrorType error) {
  char message[256];
  const char *code = bare_bonjour_apple__error(syscall, failure, error, message, sizeof(message));

  int err = js_throw_error(env, code, message);
  assert(err == 0);
}

// Touches nothing it was given once the function returns, as the function
// may have freed it.
template <typename... A>
static void
bare_bonjour_apple__call(js_env_t *env, js_ref_t *receiver, js_ref_t *ref, A... args) {
  int err;

  js_handle_scope_t *scope;
  err = js_open_handle_scope(env, &scope);
  assert(err == 0);

  js_value_t *ctx;
  err = js_get_reference_value(env, receiver, &ctx);
  assert(err == 0);

  js_value_t *function;
  err = js_get_reference_value(env, ref, &function);
  assert(err == 0);

  err = js_call_function_with_checkpoint(env, js_function_t<void, js_receiver_t, A...>(function), js_receiver_t(ctx), args...);
  assert(err != js_pending_exception);

  err = js_close_handle_scope(env, scope);
  assert(err == 0);
}

// The request can't deliver anything more after an error, so stop polling it
// and leave it for JavaScript to close.
static void
bare_bonjour_apple__fail(bare_bonjour_apple_t *self, DNSServiceErrorType error) {
  int err;

  err = uv_poll_stop(&self->poll);
  assert(err == 0);

  char message[256];
  const char *code = bare_bonjour_apple__error(self->syscall, self->failure, error, message, sizeof(message));

  bare_bonjour_apple__call(self->env, self->ctx, self->on_error, std::string(code), std::string(message));
}

// An operation that fails delivers nothing more, and is left for JavaScript to
// stop.
static void
bare_bonjour_apple__fail_op(bare_bonjour_apple_op_t *self, DNSServiceErrorType error) {
  char message[256];
  const char *code = bare_bonjour_apple__error(self->syscall, "BROWSE_FAILED", error, message, sizeof(message));

  bare_bonjour_apple__call(self->connection->env, self->ctx, self->on_error, std::string(code), std::string(message));
}

static void
bare_bonjour_apple__on_poll(uv_poll_t *handle, int status, int events) {
  auto self = reinterpret_cast<bare_bonjour_apple_t *>(handle);

  if (status < 0) return bare_bonjour_apple__fail(self, kDNSServiceErr_Unknown);

  int fd = DNSServiceRefSockFD(self->ref);
  DNSServiceErrorType error = kDNSServiceErr_NoError;

  // Drain results already buffered on the daemon socket into one flush batch,
  // bounded so a burst never starves the rest of the loop.
  for (int i = 0; i < 64; i++) {
    error = DNSServiceProcessResult(self->ref);

    // A callback may have closed the request, which also deallocates the ref.
    if (self->closing) return;

    if (error != kDNSServiceErr_NoError) return bare_bonjour_apple__fail(self, error);

    if (!self->shared) break;

    struct pollfd pfd = {fd, POLLIN, 0};
    if (poll(&pfd, 1, 0) <= 0 || (pfd.revents & POLLIN) == 0) break;
  }

  // On a shared connection kDNSServiceFlagsMoreComing counts the results of
  // every operation, so the end of a batch is said here instead.
  if (self->shared) bare_bonjour_apple__call(self->env, self->ctx, self->on_result);
}

static void
bare_bonjour_apple__delete_op(bare_bonjour_apple_op_t *self) {
  int err;

  js_env_t *env = self->connection->env;

  err = js_delete_reference(env, self->on_error);
  assert(err == 0);

  err = js_delete_reference(env, self->on_result);
  assert(err == 0);

  err = js_delete_reference(env, self->ctx);
  assert(err == 0);

  delete self;
}

static void
bare_bonjour_apple__on_close(uv_handle_t *handle) {
  auto self = reinterpret_cast<bare_bonjour_apple_t *>(handle);

  int err;

  js_env_t *env = self->env;

  js_deferred_teardown_t *teardown = self->teardown;

  err = js_delete_reference(env, self->on_error);
  assert(err == 0);

  err = js_delete_reference(env, self->on_result);
  assert(err == 0);

  err = js_delete_reference(env, self->ctx);
  assert(err == 0);

  delete self;

  err = js_finish_deferred_teardown_callback(teardown);
  assert(err == 0);
}

static void
bare_bonjour_apple__close(bare_bonjour_apple_t *self) {
  if (self->closing) return;

  self->closing = true;

  uv_close(reinterpret_cast<uv_handle_t *>(&self->poll), bare_bonjour_apple__on_close);

  // Also ends, and frees, every operation still sharing the connection.
  DNSServiceRefDeallocate(self->ref);

  for (auto op : self->ops) {
    bare_bonjour_apple__delete_op(op);
  }

  self->ops.clear();
}

static void
bare_bonjour_apple__on_teardown(js_deferred_teardown_t *handle, void *data) {
  bare_bonjour_apple__close(static_cast<bare_bonjour_apple_t *>(data));
}

template <typename F>
static js_external_t<bare_bonjour_apple_t>
bare_bonjour_apple__start(
  js_env_t *env,
  bare_bonjour_apple_t *self,
  DNSServiceErrorType error,
  js_object_t ctx,
  F on_result,
  bare_bonjour_apple__on_error_fn on_error
) {
  int err;

  if (error != kDNSServiceErr_NoError) {
    bare_bonjour_apple__throw(env, self->syscall, self->failure, error);

    delete self;

    return {};
  }

  self->env = env;

  err = js_create_reference(env, static_cast<js_value_t *>(ctx), 1, &self->ctx);
  assert(err == 0);

  err = js_create_reference(env, static_cast<js_value_t *>(on_result), 1, &self->on_result);
  assert(err == 0);

  err = js_create_reference(env, static_cast<js_value_t *>(on_error), 1, &self->on_error);
  assert(err == 0);

  err = js_add_deferred_teardown_callback(env, bare_bonjour_apple__on_teardown, self, &self->teardown);
  assert(err == 0);

  uv_loop_t *loop;
  err = js_get_env_loop(env, &loop);
  assert(err == 0);

  err = uv_poll_init(loop, &self->poll, DNSServiceRefSockFD(self->ref));
  assert(err == 0);

  err = uv_poll_start(&self->poll, UV_READABLE, bare_bonjour_apple__on_poll);
  assert(err == 0);

  js_external_t<bare_bonjour_apple_t> result;
  err = js_create_external(env, self, result);
  assert(err == 0);

  return result;
}

// An operation to start on the connection, which it shares by copying its ref.
static bare_bonjour_apple_op_t *
bare_bonjour_apple__op(js_env_t *env, js_external_t<bare_bonjour_apple_t> handle, const char *syscall) {
  bare_bonjour_apple_t *connection;
  int err = js_get_value(env, handle, connection);
  assert(err == 0);

  auto self = new bare_bonjour_apple_op_t();

  self->ref = connection->ref;
  self->connection = connection;
  self->syscall = syscall;

  return self;
}

template <typename F>
static js_external_t<bare_bonjour_apple_op_t>
bare_bonjour_apple__start_op(
  js_env_t *env,
  bare_bonjour_apple_op_t *self,
  DNSServiceErrorType error,
  js_object_t ctx,
  F on_result,
  bare_bonjour_apple__on_error_fn on_error
) {
  int err;

  if (error != kDNSServiceErr_NoError) {
    bare_bonjour_apple__throw(env, self->syscall, "BROWSE_FAILED", error);

    delete self;

    return {};
  }

  err = js_create_reference(env, static_cast<js_value_t *>(ctx), 1, &self->ctx);
  assert(err == 0);

  err = js_create_reference(env, static_cast<js_value_t *>(on_result), 1, &self->on_result);
  assert(err == 0);

  err = js_create_reference(env, static_cast<js_value_t *>(on_error), 1, &self->on_error);
  assert(err == 0);

  self->connection->ops.insert(self);

  js_external_t<bare_bonjour_apple_op_t> result;
  err = js_create_external(env, self, result);
  assert(err == 0);

  return result;
}

static bool
bare_bonjour_apple__srv(uint16_t len, const void *record, std::string &host, uint32_t &port) {
  // RFC 2782: priority (2), weight (2), port (2), uncompressed target name.
  if (len < 7 || record == nullptr) return false;

  auto bytes = static_cast<const uint8_t *>(record);

  port = (static_cast<uint32_t>(bytes[4]) << 8) | bytes[5];

  host.clear();

  size_t i = 6;

  while (i < len) {
    uint8_t label_len = bytes[i++];

    if (label_len == 0) return !host.empty();
    if ((label_len & 0xc0) != 0 || i + label_len > len) return false;
    if (host.size() + label_len + 1 >= kDNSServiceMaxDomainName) return false;

    host.append(reinterpret_cast<const char *>(bytes + i), label_len);
    host.push_back('.');
    i += label_len;
  }

  return false;
}

static bare_bonjour_apple_txt_t
bare_bonjour_apple__txt(uint16_t len, const void *record) {
  bare_bonjour_apple_txt_t txt;

  uint16_t count = TXTRecordGetCount(len, record);

  for (uint16_t i = 0; i < count; i++) {
    char key[256];
    uint8_t value_len;
    const void *value;

    DNSServiceErrorType error = TXTRecordGetItemAtIndex(len, record, i, sizeof(key), key, &value_len, &value);

    // An empty TXT record holds a single empty string, which has no key.
    if (error != kDNSServiceErr_NoError || key[0] == '\0') continue;

    txt.emplace_back(key, value ? std::string(static_cast<const char *>(value), value_len) : std::string());
  }

  return txt;
}

static void DNSSD_API
bare_bonjour_apple__on_register(
  DNSServiceRef ref,
  DNSServiceFlags flags,
  DNSServiceErrorType error,
  const char *name,
  const char *type,
  const char *domain,
  void *context
) {
  auto self = static_cast<bare_bonjour_apple_t *>(context);

  if (error != kDNSServiceErr_NoError) return bare_bonjour_apple__fail(self, error);

  bare_bonjour_apple__call(self->env, self->ctx, self->on_result, std::string(name));
}

static js_external_t<bare_bonjour_apple_t>
bare_bonjour_apple_register(
  js_env_t *env,
  js_receiver_t,
  js_object_t ctx,
  bare_bonjour_apple__on_register_fn on_register,
  bare_bonjour_apple__on_error_fn on_error,
  std::string name,
  std::string type,
  uint32_t port,
  bare_bonjour_apple_txt_t txt,
  bool unique
) {
  auto self = new bare_bonjour_apple_t();

  self->syscall = "DNSServiceRegister";
  self->failure = "ADVERTISE_FAILED";

  TXTRecordRef record;
  TXTRecordCreate(&record, 0, nullptr);

  DNSServiceErrorType error = kDNSServiceErr_NoError;

  for (auto &[key, value] : txt) {
    error = TXTRecordSetValue(&record, key.c_str(), value.size(), value.data());
    if (error != kDNSServiceErr_NoError) break;
  }

  if (error == kDNSServiceErr_NoError) {
    DNSServiceFlags flags = unique ? kDNSServiceFlagsKnownUnique : 0;

    error = DNSServiceRegister(
      &self->ref,
      flags,
      kDNSServiceInterfaceIndexAny,
      name.c_str(),
      type.c_str(),
      nullptr,
      nullptr,
      htons(port),
      TXTRecordGetLength(&record),
      TXTRecordGetBytesPtr(&record),
      bare_bonjour_apple__on_register,
      self
    );
  }

  TXTRecordDeallocate(&record);

  return bare_bonjour_apple__start(env, self, error, ctx, on_register, on_error);
}

static js_external_t<bare_bonjour_apple_t>
bare_bonjour_apple_connect(
  js_env_t *env,
  js_receiver_t,
  js_object_t ctx,
  bare_bonjour_apple__on_flush_fn on_flush,
  bare_bonjour_apple__on_error_fn on_error
) {
  auto self = new bare_bonjour_apple_t();

  self->syscall = "DNSServiceCreateConnection";
  self->failure = "BROWSE_FAILED";
  self->shared = true;

  DNSServiceErrorType error = DNSServiceCreateConnection(&self->ref);

  return bare_bonjour_apple__start(env, self, error, ctx, on_flush, on_error);
}

static void DNSSD_API
bare_bonjour_apple__on_browse(
  DNSServiceRef ref,
  DNSServiceFlags flags,
  uint32_t interface_index,
  DNSServiceErrorType error,
  const char *name,
  const char *type,
  const char *domain,
  void *context
) {
  auto self = static_cast<bare_bonjour_apple_op_t *>(context);

  if (error != kDNSServiceErr_NoError) return bare_bonjour_apple__fail_op(self, error);

  bare_bonjour_apple__call(self->connection->env, self->ctx, self->on_result, (flags & kDNSServiceFlagsAdd) != 0, interface_index, std::string(name), std::string(type), std::string(domain));
}

static js_external_t<bare_bonjour_apple_op_t>
bare_bonjour_apple_browse(
  js_env_t *env,
  js_receiver_t,
  js_external_t<bare_bonjour_apple_t> connection,
  js_object_t ctx,
  bare_bonjour_apple__on_browse_fn on_browse,
  bare_bonjour_apple__on_error_fn on_error,
  std::string type
) {
  auto self = bare_bonjour_apple__op(env, connection, "DNSServiceBrowse");

  DNSServiceErrorType error = DNSServiceBrowse(&self->ref, kDNSServiceFlagsShareConnection, kDNSServiceInterfaceIndexAny, type.c_str(), nullptr, bare_bonjour_apple__on_browse, self);

  return bare_bonjour_apple__start_op(env, self, error, ctx, on_browse, on_error);
}

static void DNSSD_API
bare_bonjour_apple__on_record(
  DNSServiceRef ref,
  DNSServiceFlags flags,
  uint32_t interface_index,
  DNSServiceErrorType error,
  const char *fullname,
  uint16_t rrtype,
  uint16_t rrclass,
  uint16_t rdlen,
  const void *rdata,
  uint32_t ttl,
  void *context
) {
  auto self = static_cast<bare_bonjour_apple_op_t *>(context);

  if (error != kDNSServiceErr_NoError) return bare_bonjour_apple__fail_op(self, error);

  bool add = (flags & kDNSServiceFlagsAdd) != 0;

  if (rrtype == kDNSServiceType_SRV) {
    std::string host;
    uint32_t port = 0;

    if (add && !bare_bonjour_apple__srv(rdlen, rdata, host, port)) return;

    bare_bonjour_apple__call(self->connection->env, self->ctx, self->on_result, add, host, port);
    return;
  }

  bare_bonjour_apple_txt_t txt;

  if (add && rrtype == kDNSServiceType_TXT) txt = bare_bonjour_apple__txt(rdlen, rdata);

  bare_bonjour_apple__call(self->connection->env, self->ctx, self->on_result, add, txt);
}

// Watches the SRV or TXT record of a service: for SRV its target host and
// port directly from rdata, and for TXT its entries.
static js_external_t<bare_bonjour_apple_op_t>
bare_bonjour_apple_query_record(
  js_env_t *env,
  js_receiver_t,
  js_external_t<bare_bonjour_apple_t> connection,
  js_object_t ctx,
  js_object_t on_record,
  bare_bonjour_apple__on_error_fn on_error,
  std::string name,
  std::string type,
  std::string domain,
  uint32_t rrtype
) {
  auto self = bare_bonjour_apple__op(env, connection, "DNSServiceQueryRecord");

  char fullname[kDNSServiceMaxDomainName];

  DNSServiceErrorType error = DNSServiceConstructFullName(fullname, name.c_str(), type.c_str(), domain.c_str());

  if (error == kDNSServiceErr_NoError) {
    error = DNSServiceQueryRecord(&self->ref, kDNSServiceFlagsShareConnection, kDNSServiceInterfaceIndexAny, fullname, rrtype, kDNSServiceClass_IN, bare_bonjour_apple__on_record, self);
  }

  return bare_bonjour_apple__start_op(env, self, error, ctx, on_record, on_error);
}

static void DNSSD_API
bare_bonjour_apple__on_address(
  DNSServiceRef ref,
  DNSServiceFlags flags,
  uint32_t interface_index,
  DNSServiceErrorType error,
  const char *host,
  const struct sockaddr *address,
  uint32_t ttl,
  void *context
) {
  auto self = static_cast<bare_bonjour_apple_op_t *>(context);

  if (error != kDNSServiceErr_NoError) return bare_bonjour_apple__fail_op(self, error);

  char ip[INET6_ADDRSTRLEN + 1 /* '%' */ + UV_IF_NAMESIZE] = "";

  if (address->sa_family == AF_INET) {
    uv_inet_ntop(AF_INET, &reinterpret_cast<const struct sockaddr_in *>(address)->sin_addr, ip, INET6_ADDRSTRLEN);
  } else if (address->sa_family == AF_INET6) {
    auto in6 = reinterpret_cast<const struct sockaddr_in6 *>(address);

    uv_inet_ntop(AF_INET6, &in6->sin6_addr, ip, INET6_ADDRSTRLEN);

    // A link local address only works together with the interface it's
    // scoped to, so append it as `<address>%<interface>`.
    if (IN6_IS_ADDR_LINKLOCAL(&in6->sin6_addr)) {
      size_t len = strlen(ip);
      size_t name_len = sizeof(ip) - len - 1;

      ip[len] = '%';

      if (uv_if_indextoname(interface_index, ip + len + 1, &name_len) < 0) ip[len] = '\0';
    }
  } else {
    return;
  }

  bare_bonjour_apple__call(self->connection->env, self->ctx, self->on_result, (flags & kDNSServiceFlagsAdd) != 0, std::string(ip));
}

static js_external_t<bare_bonjour_apple_op_t>
bare_bonjour_apple_get_addr_info(
  js_env_t *env,
  js_receiver_t,
  js_external_t<bare_bonjour_apple_t> connection,
  js_object_t ctx,
  bare_bonjour_apple__on_address_fn on_address,
  bare_bonjour_apple__on_error_fn on_error,
  std::string host
) {
  auto self = bare_bonjour_apple__op(env, connection, "DNSServiceGetAddrInfo");

  DNSServiceErrorType error = DNSServiceGetAddrInfo(&self->ref, kDNSServiceFlagsShareConnection, kDNSServiceInterfaceIndexAny, kDNSServiceProtocol_IPv4 | kDNSServiceProtocol_IPv6, host.c_str(), bare_bonjour_apple__on_address, self);

  return bare_bonjour_apple__start_op(env, self, error, ctx, on_address, on_error);
}

// Closes a registration or a connection, the latter with its operations.
static void
bare_bonjour_apple_close(js_env_t *env, js_receiver_t, js_external_t<bare_bonjour_apple_t> handle) {
  bare_bonjour_apple_t *self;
  int err = js_get_value(env, handle, self);
  assert(err == 0);

  bare_bonjour_apple__close(self);
}

// Ends one operation. Never after its connection closed, which freed it.
static void
bare_bonjour_apple_stop(js_env_t *env, js_receiver_t, js_external_t<bare_bonjour_apple_op_t> handle) {
  bare_bonjour_apple_op_t *self;
  int err = js_get_value(env, handle, self);
  assert(err == 0);

  DNSServiceRefDeallocate(self->ref);

  self->connection->ops.erase(self);

  bare_bonjour_apple__delete_op(self);
}

static js_value_t *
bare_bonjour_apple_exports(js_env_t *env, js_value_t *exports) {
  int err;

#define V(name, fn) \
  err = js_set_property<fn>(env, exports, name); \
  assert(err == 0);

  V("register", bare_bonjour_apple_register)
  V("connect", bare_bonjour_apple_connect)
  V("browse", bare_bonjour_apple_browse)
  V("queryRecord", bare_bonjour_apple_query_record)
  V("getAddrInfo", bare_bonjour_apple_get_addr_info)
  V("close", bare_bonjour_apple_close)
  V("stop", bare_bonjour_apple_stop)
#undef V

#define V(name, n) \
  { \
    js_value_t *val; \
    err = js_create_uint32(env, n, &val); \
    assert(err == 0); \
    err = js_set_named_property(env, exports, name, val); \
    assert(err == 0); \
  }

  V("TYPE_SRV", kDNSServiceType_SRV)
  V("TYPE_TXT", kDNSServiceType_TXT)
#undef V

  return exports;
}

BARE_MODULE(bare_bonjour_apple, bare_bonjour_apple_exports)
