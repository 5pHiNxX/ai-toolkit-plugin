// SHA-256 of historically shipped agent files after setup appended its marker.
// Unknown or edited files are deliberately not considered Toolkit-owned.
export const obsoleteAgentHashes = {
  developer: [
    'c112ee61862d38c4f0518672e56977a3afe53ca3e3f45e6f29bb79db01f65992',
    '9b24c9f55fd7b630195fccf71a508a5c21f08f0b034decf8eb4aca3030fa9dd4',
    '1d78e72311faa0a8872fb94245f4f98582cad8d5e112b2d1f5ce9334ac73c42a',
  ],
  'developer-lite': [
    'a1c78f2f17dc8696e62beff3727ca2657d5a9d60b49e5ba0fb877ae6bbbe9642',
    '18904113a1afd9679ecff0f3a44f2e1af8d1985fc72eaab23455a0c22f122863',
    '68748adb5fb28a82bfd142a65ff19437fbf618a4b9bc9855bc873da7fa04ede8',
  ],
  explorer: [
    '2e3e2e58e170fda3acd687a835ef9e98ddf3b5ac443353ee4706c1ee42a2fd3f',
    'e89bf6c89bd89c05b49dfd1d854881688cf983d2757fcf27a5ddcfae73c1c225',
    '71b54ba69628e7ae413811eab82621f6bb0d030ab389dd974fb8158d8811446a',
  ],
  librarian: [
    '77b196191fe1cd15b20c17c978fb48189142d16d7bdeaedbfe2f87485794d778',
    '52790ef0c7912509a1795bee15de3e046fb709c62aeaa7874a898e58cccc6e70',
    '37cc44afb570ab05e81fed1e7dbd451105967980179be3aede0340bdfa2f43d7',
  ],
  'orchestrator-delegate': [
    '5fb80f6f2c14e4f9701e29d05c806444281d6c4cd79cf0cfd1e2feaebe2f84d5',
    '8064c17b63d03928d7bb7f5888614d22255bb17e48e8dd4ed73803609abee6a4',
    '151bc3ab9daf68f0768674aa991ce6d3cc29da988e7f2728aa25207074158747',
    'de50264a210f9c656a7f496f4df379a787ee82451ac955663c4e676c4d978d12',
  ],
};
