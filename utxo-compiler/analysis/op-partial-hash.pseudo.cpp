// MANUALLY RECONSTRUCTED PSEUDOCODE -- NOT OFFICIAL C++ SOURCE.
// Date: 2026-12-16. No automatic decompiler was run.
// Binary SHA256: 30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c
// Symbol: apc_debug::BVMSimulator::op_partial_hash(), ELF VA 0x20ecb0, size 0x650.
// Local variable/helper names below are assigned by the analyst.
// Deliberately not buildable: Stack, Bytes and sha256Fresh are explanatory helpers.
// Allocation/destruction, vector growth, stack canary and exception cleanup omitted.

void reconstructed_op_partial_hash(Stack& stack) {
    // 0x20ecd6..0x20ece2: checks >= 3 stack elements before any pop.
    if (stack.size() < 3)
        throw Error("OP_PARTIAL_HASH requires at least 3 elements on stack");

    Bytes sizeBytes = stack.pop();  // call at 0x20ecfc, local at rsp+0x20
    Bytes midstate  = stack.pop();  // call at 0x20ed07, local at rsp+0x40
    Bytes suffix    = stack.pop();  // call at 0x20ed1c, local at rsp+0x60

    // 0x20ed21..0x20edb2; empty case at 0x20f208.
    // Observed unsigned byte accumulation; not a claim of node ScriptNum conformance.
    uint64_t total = 0;
    for (size_t i = 0; i < min(sizeBytes.size(), size_t(8)); ++i)
        total |= uint64_t(sizeBytes[i]) << (8 * i);

    Bytes result;
    if (midstate.empty()) { // branch at 0x20ee19 -> 0x20f0d8
        if (total != suffix.size())
            throw Error("OP_PARTIAL_HASH: size mismatch when vchPartHash is empty");
        result = sha256Fresh(suffix); // 0x20f0fe -> 0x209170
    } else {
        if (midstate.size() != 32) // 0x20ee25 -> cold 0x42a8b
            throw Error("OP_PARTIAL_HASH: invalid vchPartHash size (must be 0 or 32)");
        if (total < suffix.size()) // unsigned comparison at 0x20ee2f -> cold 0x42a3a
            throw Error("OP_PARTIAL_HASH: size mismatch when vchPartHash is present");

        uint64_t processed = total - suffix.size(); // 0x20ee42
        Bytes message = midstate;                  // range insert at 0x20ee80
        message.append(encodeLE64(processed));      // native LE store at 0x20eead
        message.append(suffix);                    // range insert at 0x20eec9
        result = sha256Fresh(message);              // 0x20eeec -> 0x209170
        // This is the observed release behaviour, NOT a proposed correct algorithm.
        // The node reference restores SHA256 state instead of hashing these bytes.
    }
    stack.push(result); // StackElement constructor 0x20ef55; push 0x20ef60.
}
